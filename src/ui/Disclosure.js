/** A regulator notice is primary-source evidence of a filed notice, not
 * independent proof of all allegations or confirmation of an incident time. */
import { isWashingtonDisclosure } from '../telemetry/shared/locations.js?v=27';
export function isOfficialDisclosure(incident) {
  return isWashingtonDisclosure(incident);
}
export function submissionDay(incident) {
  if (!isOfficialDisclosure(incident)) return null;
  if (incident.disclosure.datePrecision !== 'day') return null;
  const value = incident.disclosure.submittedDate;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const test = Date.parse(value+'T00:00:00Z');
  return Number.isFinite(test) && new Date(test).toISOString().slice(0,10) === value ? value : null;
}
export function officialDateLabel(incident) {
  const day = submissionDay(incident);
  return day ? `Submitted ${day} · time not published` : 'Submission date not stated';
}
