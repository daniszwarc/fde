import { formatShowing, hoursSince, matches, parseState, serializeState } from "./filter.js";

// Progressive enhancement: the page is complete HTML already. This only shows or hides existing rows.
// No markup is built from data, nothing is fetched and nothing is stored. Text is only ever set with textContent.

const $ = (id) => document.getElementById(id);
const form = $("filters");
const list = $("jobs");
const i18n = JSON.parse($("i18n").textContent);
const cfg = { defaultAge: i18n.defaultAgeDays, ageOptions: i18n.ageOptions };

const rows = [...list.children].map((el) => ({
  el,
  category: el.dataset.category ?? "",
  remote: el.dataset.remote === "1",
  intern: el.dataset.intern === "1",
  company: el.dataset.company ?? "",
  q: el.dataset.q ?? "",
  age: Number(el.dataset.age),
}));

const q = $("q");
const company = $("company");
const age = $("age");
const remote = $("remote");
const hideInterns = $("hide-interns");
const pills = [...form.querySelectorAll(".pill[data-cat]")];

let state = parseState(location.search, cfg);

function applyToControls() {
  q.value = state.q;
  company.value = [...company.options].some((o) => o.value === state.company) ? state.company : "";
  state.company = company.value;
  age.value = state.age === null ? "all" : String(state.age);
  remote.checked = state.remote;
  hideInterns.checked = !state.interns;
  for (const p of pills) p.setAttribute("aria-pressed", String(p.dataset.cat === state.cat));
}

function render() {
  let shown = 0;
  for (const r of rows) {
    const ok = matches(r, state);
    r.el.hidden = !ok;
    if (ok) shown++;
  }
  $("count").textContent = formatShowing(i18n.showing, shown, rows.length, i18n.jobsWord);
  $("empty").hidden = shown !== 0;
  const qs = serializeState(state, cfg);
  history.replaceState(null, "", qs ? `?${qs}` : location.pathname);
}

form.addEventListener("submit", (e) => e.preventDefault());
q.addEventListener("input", () => {
  state.q = q.value.slice(0, 100);
  render();
});
company.addEventListener("change", () => {
  state.company = company.value;
  render();
});
age.addEventListener("change", () => {
  state.age = age.value === "all" ? null : Number(age.value);
  render();
});
remote.addEventListener("change", () => {
  state.remote = remote.checked;
  render();
});
hideInterns.addEventListener("change", () => {
  state.interns = !hideInterns.checked;
  render();
});
for (const p of pills) {
  p.addEventListener("click", () => {
    state.cat = p.dataset.cat ?? "";
    for (const x of pills) x.setAttribute("aria-pressed", String(x === p));
    render();
  });
}
$("reset").addEventListener("click", () => {
  state = parseState("", cfg);
  applyToControls();
  render();
  q.focus();
});

const stale = $("stale");
if (hoursSince(stale.dataset.updated ?? "", Date.now()) > i18n.staleAfterHours) stale.hidden = false;

applyToControls();
render();
form.hidden = false;
