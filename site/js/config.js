export const CONFIG = {
  // Small footer units only (Jon, 10 Dec 2026: "small ads"): sir-list-footer and sir-school-footer.
  adsense: { client: "ca-pub-5764635530350909", slots: { listFooter: "5402512550", aboutPage: "", schoolAfterAdmissions: "", schoolFooter: "1135964482" }, nonPersonalised: true },
  // Shares the RecOS organisation's only project (its plan allows one), so every event
  // carries site: "schoolsinreach" and can be filtered out of anything else in there.
  posthog: { key: "phc_oTseg3qqEWn88i3etv4UNPP564zcEk46FTk76M8SzgBH", host: "https://eu.i.posthog.com", cookieless: true },
  agents: { checkoutUrl: "https://buy.stripe.com/00w7sN8Of3e3dnfgS6bQY01", contactEmail: "hello@hammantlabs.com" },
  // Demand test for the paid "Your chances" report (site/js/report-offer.js). The offer shows on
  // Reception results in councils with cut-offs until endsOn. notifyUrl is the sign-up endpoint in
  // deploy/report-signups/; empty it to keep the offer but drop the email box.
  // Off since 10 Dec 2026 (Jon's call: shown 53 times, clicked once in 30 days). The report's endpoint
  // and privacy wording are untouched; set enabled back to true to show the panel again.
  parentsReport: { enabled: false, price: "£9.99", endsOn: "2027-01-15", notifyUrl: "https://pages.hammantlabs.com/sir-report/api/notify" },
  // Also written into privacy.html, about.html and contact/index.html, so it shows without a script;
  // pipeline/seo/test_widget.py and test_static_pages.py fail if they differ.
  contactEmail: "hello@hammantlabs.com",
};
