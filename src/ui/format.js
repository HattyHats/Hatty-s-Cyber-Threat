/**
 * Shared display helpers. Every external string must pass through escapeHtml
 * before it is placed in innerHTML.
 */

import { INCIDENT_TYPES } from '../config.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safeUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(String(value), window.location.origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.href;
  } catch {
    return null;
  }
}

export function typeMeta(incident) {
  return INCIDENT_TYPES[incident?.kindGroup] || INCIDENT_TYPES.CYBERATTACK;
}

// The Date constructor treats null (and some other invalid values) as the
// Unix epoch. Keep an unknown report timestamp distinct from a valid time.
export function reportTimestamp(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (!(value instanceof Date) && typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function formatClockUTC(date = new Date()) {
  const timestamp = reportTimestamp(date);
  return timestamp === null ? '—' : new Date(timestamp).toISOString().slice(11, 19);
}

export function formatShortUTC(value) {
  const timestamp = reportTimestamp(value);
  if (timestamp === null) return 'Unknown time';
  const date = new Date(timestamp);
  const month = MONTHS[date.getUTCMonth()];
  const day = String(date.getUTCDate()).padStart(2, '0');
  const hours = String(date.getUTCHours()).padStart(2, '0');
  const minutes = String(date.getUTCMinutes()).padStart(2, '0');
  return `${month} ${day} · ${hours}:${minutes} UTC`;
}

export function formatUTCDateTime(value) {
  const timestamp = reportTimestamp(value);
  if (timestamp === null) return 'Unknown time';
  const date = new Date(timestamp);
  const month = MONTHS[date.getUTCMonth()];
  const day = String(date.getUTCDate()).padStart(2, '0');
  const year = date.getUTCFullYear();
  const hours = String(date.getUTCHours()).padStart(2, '0');
  const minutes = String(date.getUTCMinutes()).padStart(2, '0');
  return `${month} ${day}, ${year} · ${hours}:${minutes} UTC`;
}

export function formatRelativeTime(value, now = Date.now()) {
  const timestamp = reportTimestamp(value);
  if (timestamp === null) return 'Unknown time';
  // Never imply a future-dated report happened just now. This may reflect
  // publication clock skew, so surface the source time rather than guessing.
  if (!Number.isFinite(now)) return formatShortUTC(value);
  if (timestamp > now) return `Future-dated · ${formatShortUTC(value)}`;
  const diffMs = now - timestamp;
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return formatShortUTC(value);
}

export function locationLabel(incident) {
  const location = incident?.location;
  if (!location) return 'Location not stated';
  if (location.place && location.place !== location.country) {
    return `${location.place}, ${location.country}`;
  }
  return location.country || location.place || 'Location not stated';
}

export function translationInfo(incident) {
  const info = incident?.translation || null;
  const fields = info?.fields && typeof info.fields === 'object' ? info.fields : {};
  const failedFields = Object.keys(fields).filter((field) => fields[field] === 'failed');
  const translatedFields = Object.keys(fields).filter((field) => fields[field] === 'translated');
  const translated = Boolean(info?.translated || translatedFields.length > 0);
  const status = info?.status || (translated ? 'translated' : 'source-english');
  const failed = failedFields.length > 0 || status === 'failed' || status === 'partial';
  const names = Array.isArray(info?.sourceLanguageNames) ? info.sourceLanguageNames.filter(Boolean) : [];
  return {
    fields,
    failedFields,
    translated,
    failed,
    partial: translated && failed,
    untranslated: !translated && failed,
    languages: names.length ? names.join(', ') : 'source language',
    provider: info?.provider || 'Google Translate'
  };
}

export function translationLabel(incident) {
  const info = translationInfo(incident);
  if (info.translated) return `Translated from ${info.languages}${info.partial ? ' (partial)' : ''}`;
  if (info.untranslated) return 'Translation unavailable · original text shown';
  return '';
}

export function formatNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number.toLocaleString('en-US') : '0';
}

