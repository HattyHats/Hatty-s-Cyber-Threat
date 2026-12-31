/** Publication sources refresh quickly. The official notice dataset is
 * deliberately polled only every six hours, with modest scheduling grace.
 * The longer source window never extends the freshness of a snapshot itself. */
export const REPORT_SOURCE_MAX_AGE_MS = 15 * 60_000;
export const OFFICIAL_NOTICE_MAX_AGE_MS = 6 * 60 * 60_000 + 45 * 60_000;
export function sourceCheckMaxAgeMs(source) {
  return source?.id === 'washington-ag-disclosures' ? OFFICIAL_NOTICE_MAX_AGE_MS : REPORT_SOURCE_MAX_AGE_MS;
}
