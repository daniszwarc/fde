import { SITE } from "./config.ts";

// Every visible string lives here. A French version is a second file with the same shape (strings.fr.ts).
// House style for this copy: no em dashes.

export type Strings = {
  documentTitle: string;
  metaDescription: string;
  shareTitle: string;
  heading: string;
  tagline: string;
  sub: string;
  skipToJobs: string;
  jobsWord: { one: string; many: string };
  companiesWord: { one: string; many: string };
  updatedLabel: string;
  staleNotice: string;
  filtersLabel: string;
  searchLabel: string;
  searchPlaceholder: string;
  categoryLabel: string;
  categoryAll: string;
  categories: Record<"fde" | "ai-engineer" | "ai-dev" | "ai-company", { label: string; help: string }>;
  companyLabel: string;
  allCompanies: string;
  ageLabel: string;
  /** Template: {n} days. */
  ageOption: string;
  ageAny: string;
  /** Template: {n} is the configured default number of days. */
  ageNote: string;
  remoteOnly: string;
  hideInterns: string;
  helpSummary: string;
  /** Template: {n} shown, {total} all, {jobs} the word for jobs. */
  showing: string;
  emptyTitle: string;
  clearFilters: string;
  posted: string;
  added: string;
  remoteBadge: string;
  internBadge: string;
  opensInNewTab: string;
  footerFetch: string;
  footerApply: string;
  footerPrivacy: string;
  tzLabel: string;
  am: string;
  pm: string;
};

export const strings: Strings = {
  documentTitle: `${SITE.title}: forward deployed and AI engineering jobs in Canada`,
  metaDescription:
    `A free list of forward deployed engineer and AI engineering jobs at companies hiring in Canada, updated every ${SITE.refreshEveryHours} hours. No signup, no ads.`,
  shareTitle: SITE.title,
  heading: SITE.title,
  tagline: "Forward deployed and AI engineering jobs at companies hiring in Canada.",
  sub: `Free. No signup, no ads, no tracking. Updated every ${SITE.refreshEveryHours} hours.`,
  skipToJobs: "Skip to jobs",
  jobsWord: { one: "job", many: "jobs" },
  companiesWord: { one: "company", many: "companies" },
  updatedLabel: "Updated",
  staleNotice: `This list was last updated more than ${SITE.staleAfterHours} hours ago, so some jobs may be out of date.`,
  filtersLabel: "Filter jobs",
  searchLabel: "Search title or company",
  searchPlaceholder: "Search",
  categoryLabel: "Category",
  categoryAll: "All",
  categories: {
    fde: {
      label: "FDE",
      help: "Forward deployed engineer roles, where engineers work directly with customers to deploy a product.",
    },
    "ai-engineer": {
      label: "AI engineer",
      help: "The job title itself names AI, machine learning or a similar field, such as Applied AI Engineer.",
    },
    "ai-dev": {
      label: "AI dev",
      help: "A software role whose description is heavy on LLMs, agents and similar tools, even though the title does not say so.",
    },
    "ai-company": {
      label: "AI company",
      help: "An engineering role at a company whose main product is AI.",
    },
  },
  companyLabel: "Company",
  allCompanies: "All companies",
  ageLabel: "Posted",
  ageOption: "Last {n} days",
  ageAny: "Any time",
  ageNote: "A job older than {n} days may be an evergreen posting.",
  remoteOnly: "Remote only",
  hideInterns: "Hide internships",
  helpSummary: "What do the categories mean?",
  showing: "Showing {n} of {total} {jobs}",
  emptyTitle: "No jobs match these filters.",
  clearFilters: "Clear filters",
  posted: "Posted",
  added: "Added",
  remoteBadge: "Remote",
  internBadge: "Internship",
  opensInNewTab: "opens in a new tab",
  footerFetch: `Jobs are fetched every ${SITE.refreshEveryHours} hours from the public career boards of the companies listed here.`,
  footerApply:
    "Always apply on the company's own site: every link goes to the original posting, and a job can change or close before the next update.",
  footerPrivacy: "No accounts, no ads, no cookies and no trackers.",
  tzLabel: "ET",
  am: "a.m.",
  pm: "p.m.",
};
