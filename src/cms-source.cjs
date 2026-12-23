'use strict';

const CMS_DATASET_PAGE = 'https://data.cms.gov/provider-data/dataset/xubh-q36u';

function findCmsCsvUrl(html, baseUrl = CMS_DATASET_PAGE) {
  const source = String(html || '').replace(/\\\\\//g, '/').replace(/&amp;/g, '&');
  const candidates = new Set();
  const patterns = [
    /https?:\\/\\/[^"'\\s<>\\]+?\\.csv(?:\\?[^"'\\s<>\\]*)?/gi,
    /(?:href|data-href|download-url|downloadurl)=["']([^"']+?\\.csv(?:\\?[^"']*)?)["']/gi
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const value = match[1] || match[0];
      try {
        const url = new URL(value, baseUrl);
        if (url.protocol === 'https:' && url.hostname === 'data.cms.gov' && url.pathname.toLowerCase().endsWith('.csv')) candidates.add(url.href);
      } catch {}
    }
  }
  const result = [...candidates].find(url => /hospital.*general.*information/i.test(decodeURIComponent(new URL(url).pathname)))
    || [...candidates].find(url => /\\.csv(?:\\?|$)/i.test(url));
  if (!result) throw new Error('CMS Hospital General Information CSV link was not found on the official dataset page.');
  return result;
}

function parseCsv(text) {
  const input = String(text || '').replace(/^\\uFEFF/, '');
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field.length === 0) quoted = true;
    else if (char === ',') { row.push(field); field = ''; }
    else if (char === '\\n' || char === '\\r') {
      if (char === '\\r' && input[i + 1] === '\\n') i++;
      row.push(field); field = '';
      if (row.some(value => value !== '')) rows.push(row);
      row = [];
    } else field += char;
  }
  if (quoted) throw new Error('CMS CSV is malformed: an open quoted field was not closed.');
  if (field.length || row.length) { row.push(field); if (row.some(value => value !== '')) rows.push(row); }
  if (rows.length < 2) throw new Error('CMS CSV did not contain a header and any hospital records.');
  const headers = rows.shift().map(value => value.trim());
  if (!headers.some(value => ['facility_id','facility id'].includes(value.toLowerCase()))
      || !headers.some(value => ['facility_name','facility name'].includes(value.toLowerCase()))) {
    throw new Error('CMS CSV headers did not match the expected Hospital General Information dataset.');
  }
  return rows.map(values => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ''])));
}

module.exports = { CMS_DATASET_PAGE, findCmsCsvUrl, parseCsv };
