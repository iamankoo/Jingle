import type { ReportCategory } from '../../services/types';

export const REPORT_LABELS: Record<ReportCategory, string> = {
  nudity_sexual_content: 'Nudity or sexual content',
  harassment_bullying: 'Harassment or bullying',
  threats_abuse: 'Threats or abuse',
  suspected_underage: 'They appear to be under 18',
  spam_advertising: 'Spam or advertising',
  impersonation: 'Impersonation',
  scam: 'Scam',
  other_inappropriate: 'Something else',
};

export const warningText = (reason: string): string =>
  Object.hasOwn(REPORT_LABELS, reason) ? REPORT_LABELS[reason as ReportCategory] : 'Breaking the community rules';
