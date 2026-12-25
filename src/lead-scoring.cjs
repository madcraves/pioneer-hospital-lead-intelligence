'use strict';

const LEAD_SCORE_SQL = "(CASE WHEN COALESCE(phone,'')<>'' THEN 15 ELSE 0 END + CASE WHEN COALESCE(website,'')<>'' THEN 10 ELSE 0 END + CASE WHEN COALESCE(contact_email,'')<>'' THEN 15 ELSE 0 END + CASE WHEN COALESCE(contact_verified_at,'')<>'' THEN 5 ELSE 0 END + CASE WHEN COALESCE(address,'')<>'' AND COALESCE(city,'')<>'' AND COALESCE(state,'')<>'' THEN 15 ELSE 0 END + CASE WHEN COALESCE(hospital_type,'')<>'' THEN 10 ELSE 0 END + CASE WHEN imported_at >= datetime('now','-90 days') THEN 10 ELSE 0 END + CASE WHEN lead_status='Qualified' THEN 5 WHEN lead_status='Contacted' THEN 7 WHEN lead_status IN ('Meeting Booked','Proposal Sent','Won') THEN 10 ELSE 0 END + CASE WHEN follow_up_date >= date('now','localtime') THEN 10 ELSE 0 END)";

function scoreLead(record = {}, now = new Date()) {
  const has = value => String(value ?? '').trim().length > 0;
  const recent = (() => {
    const parsed = Date.parse(String(record.imported_at || '').replace(' ', 'T') + (String(record.imported_at || '').endsWith('Z') ? '' : 'Z'));
    return Number.isFinite(parsed) && parsed >= now.getTime() - 90 * 86400000;
  })();
  const followUp = String(record.follow_up_date || '');
  const today = now.toISOString().slice(0, 10);
  const factors = [
    ['Phone available', has(record.phone) ? 15 : 0, 15],
    ['Website available', has(record.website) ? 10 : 0, 10],
    ['Contact email available', has(record.contact_email) ? 15 : 0, 15],
    ['Email verified', has(record.contact_verified_at) ? 5 : 0, 5],
    ['Complete practice location', has(record.address) && has(record.city) && has(record.state) ? 15 : 0, 15],
    ['Specialty / facility type', has(record.hospital_type) ? 10 : 0, 10],
    ['Recently imported (90 days)', recent ? 10 : 0, 10],
    ['Sales engagement', ({ Qualified: 5, Contacted: 7, 'Meeting Booked': 10, 'Proposal Sent': 10, Won: 10 })[record.lead_status] || 0, 10],
    ['Follow-up scheduled', followUp && followUp >= today ? 10 : 0, 10]
  ];
  return { score: factors.reduce((sum, factor) => sum + factor[1], 0), factors };
}

module.exports = { LEAD_SCORE_SQL, scoreLead };
