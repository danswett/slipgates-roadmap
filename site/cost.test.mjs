import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { validateCost, renderCostTile, COST_TARGET } from './cost.mjs';

const NOW = Date.parse('2026-11-23T20:30:00Z');
const day = (n, units = 1200 + n, merges = 4) => ({ day: `2026-11-${17 + n}`, units, merges,
  unitsPerMerge: merges ? Math.round(units / merges * 10) / 10 : null, coordinationSharePct: 71 });
const sample = (over = {}) => ({ schema: 1, generatedAt: '2026-11-23T20:05:11Z', day: '2026-11-23', units: 1200, merges: 4,
  unitsPerMerge: 300, coordinationSharePct: 71,
  roles: { Lead: { units: 600, unitsPerMerge: 150 }, Chief: { units: 252, unitsPerMerge: 63 },
    Builder: { units: 240, unitsPerMerge: 60 }, Reviewer: { units: 108, unitsPerMerge: 27 }, Other: { units: 0, unitsPerMerge: 0 } },
  series: Array.from({ length: 7 }, (_, n) => day(n)), ...over });

test('the target is 300 units per merge', () => assert.equal(COST_TARGET, 300));

test('only an exact, bounded public record validates', () => {
  assert.ok(validateCost(sample(), NOW));
  const bad = [null, [], 'x', sample({ schema: 2 }), sample({ units: -1 }), sample({ units: 1.5 }), sample({ units: '5' }),
    sample({ unitsPerMerge: NaN }), sample({ unitsPerMerge: 1e12 }), sample({ coordinationSharePct: 101 }),
    sample({ host: 'SECRET-HOST' }), sample({ series: sample().series.slice(0, 6) }),
    sample({ series: [...sample().series.slice(0, 6), { ...day(6), extra: 1 }] }),
    sample({ series: [...sample().series.slice(0, 6), { ...day(6), day: 'C:/people/bob' }] }),
    sample({ roles: { ...sample().roles, 'alice@host': { units: 1, unitsPerMerge: 1 } } }),
    sample({ roles: { Lead: { units: null, unitsPerMerge: 1 } } }),
    sample({ generatedAt: '2026-11-23T21:00:00Z' }),
    sample({ series: Array.from({ length: 7 }, () => day(6)) }),
    sample({ series: [...sample().series.slice(0, 6).reverse(), day(6)] }),
    sample({ day: '2026-11-22' }),
    sample({ merges: 0, unitsPerMerge: 5000 }), sample({ merges: null, unitsPerMerge: 5 }), sample({ unitsPerMerge: 999 }),
    sample({ series: [...sample().series.slice(0, 6), { ...day(6), unitsPerMerge: 1e7 }] }),
    JSON.parse('{"__proto__":{"x":1},"schema":1}'),
    sample({ roles: JSON.parse('{"__proto__":{"units":1,"unitsPerMerge":1}}') }), sample({ generatedAt: 'yesterday' })];
  for (const value of bad) assert.equal(validateCost(value, NOW), undefined, JSON.stringify(value)?.slice(0, 80));
  assert.ok(validateCost(sample({ merges: null, unitsPerMerge: null }), NOW), 'honest nulls are accepted');
});

test('the tile shows units per merge, the 300 target, roles, coordination share and the 7-day series', () => {
  const html = renderCostTile(validateCost(sample(), NOW), NOW);
  assert.match(html, /Cost per merge/);
  assert.match(html, />300<small>units per merge today/);
  assert.match(html, /target 300/);
  for (const role of ['Lead', 'Chief', 'Builder', 'Reviewer']) assert.match(html, new RegExp(role));
  assert.match(html, /71%[^<]*coordination|coordination[^<]*71%/);
  assert.match(html, /<caption>Units per merge, last 7 days/);
  assert.equal((html.match(/<tr><td>2026-11-/g) ?? []).length, 7);
  assert.doesNotMatch(html, /stale/i);
});

test('the verdict follows the rounded number shown', () => {
  const html = renderCostTile(validateCost(sample({ unitsPerMerge: 300.04, units: 1200.16 > 0 ? 1200 : 0 }), NOW), NOW);
  assert.match(html, />300<small>[^<]*within the 300 target/);
});

test('over the target says so in words, not only in colour', () => {
  const html = renderCostTile(validateCost(sample({ unitsPerMerge: 613.5, units: 2454 }), NOW), NOW);
  assert.match(html, /above the 300 target/);
  assert.match(renderCostTile(validateCost(sample({ unitsPerMerge: 250, units: 1000 }), NOW), NOW), /within the 300 target/);
});

test('null ratios and null days are Data unavailable, never zero', () => {
  const series = [day(0), { day: '2026-11-18', units: null, merges: null, unitsPerMerge: null, coordinationSharePct: null },
    ...Array.from({ length: 5 }, (_, n) => day(n + 2))];
  const html = renderCostTile(validateCost(sample({ merges: null, unitsPerMerge: null, series }), NOW), NOW);
  assert.match(html, /Data unavailable/);
  assert.doesNotMatch(html, />0<small>units per merge/);
  assert.match(html, /<td>2026-11-18<\/td><td>Data unavailable<\/td>/);
});

test('Copilot exclusion is explicit and zero units cannot earn a within-target verdict', () => {
  const html = renderCostTile(validateCost(sample({ units: 0, merges: 88, unitsPerMerge: 0,
    roles: {}, coordinationSharePct: null }), NOW), NOW);
  assert.match(html, /Claude Code and Codex units only; Copilot CLI usage is not included/);
  assert.match(html, /No usage recorded; Copilot cost not measured/);
  assert.doesNotMatch(html, />0<small>|within the 300 target|share is Data unavailable/);
  assert.match(html, /Gaps mean no merges or no usage data/);
  assert.match(html, /Updated Nov 23, 12:05[\s ]PM PT/);
  assert.doesNotMatch(html, /Updated 2026-11-23T/);
});

test('zero-unit series days are unmeasured gaps and labelled rows, never measured zero bars', () => {
  const series = sample().series.map(d => ({ ...d, units: 0, merges: 88, unitsPerMerge: 0 }));
  const html = renderCostTile(validateCost(sample({ units: 0, merges: 88, unitsPerMerge: 0,
    roles: {}, coordinationSharePct: null, series }), NOW), NOW);
  assert.equal((html.match(/<td>No usage recorded<\/td>/g) ?? []).length, 7);
  assert.doesNotMatch(html, /class="cost-bar|class="cost-seg|<td>0<\/td>/);
});

test('an old file shows the shared Stale badge with its own time and year; no file shows Data unavailable', () => {
  const html = renderCostTile(validateCost(sample(), NOW), NOW + 4 * 3600000);
  assert.equal(html.match(/class="stale-badge">Stale<\/span>/g)?.length, 1);
  assert.match(html, /Last good value from Nov 23, 2026, 12:05[\s ]PM PT/);
  assert.doesNotMatch(html, /Stale since|cost-stale/);
  assert.doesNotMatch(html, /<p class="sub">[^<]*<div/);  // a block inside a paragraph is invalid markup
  assert.match(html, /units per merge on 2026-11-23, target/);
  assert.doesNotMatch(renderCostTile(validateCost(sample(), NOW), Date.parse('2026-11-23T20:05:11Z') + 45 * 60000), /stale-badge/);
  assert.match(renderCostTile(validateCost(sample(), NOW), Date.parse('2026-11-23T20:05:11Z') + 45 * 60000 + 1000), /class="stale-badge">Stale/);
  assert.match(renderCostTile(undefined, NOW), /Data unavailable/);
  assert.doesNotMatch(renderCostTile(undefined, NOW), /stale-badge/);
});

function build(cost, roadmap = true) {
  const dir = mkdtempSync(join(tmpdir(), 'cost-tile-'));
  try {
    const data = join(dir, 'roadmap.json'), out = join(dir, 'out'), file = join(dir, 'cost.json');
    if (roadmap) writeFileSync(data, JSON.stringify({ updatedAt: new Date().toISOString(), epics: [],
      stats: { 'danswett/agent-bridge': { issues: { counts: { resolved: 90, total: 123 } }, commits: { total: 456 } } } }));
    if (cost !== undefined) writeFileSync(file, typeof cost === 'string' ? cost : JSON.stringify(cost));
    const run = spawnSync(process.execPath, ['site/build.mjs', data, out, join(dir, 'none.json'), join(dir, 'none2.json'), file], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return readFileSync(join(out, 'index.html'), 'utf8');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('the page builds with the tile from data/cost.json and without it', () => {
  const fresh = { ...sample(), generatedAt: new Date(Date.now() - 60000).toISOString().replace(/\.\d+Z$/, 'Z') };
  const tile = (html) => html.match(/<section class="card cost"[\s\S]*?<\/section>/)[0];
  assert.match(tile(build(fresh)), /target 300/);
  for (const missing of [undefined, '{not json']) {
    const html = tile(build(missing));
    assert.match(html, /Data unavailable/);
    assert.doesNotMatch(html, /target 300|<table/);
  }
  assert.doesNotMatch(build({ ...fresh, host: 'SECRET-HOST' }), /SECRET-HOST/);
});

// Stacked bars keep one fixed colour per role.
const withRoles = (d, split = { Lead: 0.5, Chief: 0.2, Builder: 0.2, Reviewer: 0.1, Other: 0 }) => ({ ...d,
  roles: Object.fromEntries(Object.entries(split).map(([name, share]) => [name, { units: Math.round(d.units * share),
    unitsPerMerge: Math.round(Math.round(d.units * share) / d.merges * 10) / 10 }])) });
const stacked = (over = {}) => sample({ series: Array.from({ length: 7 }, (_, n) => withRoles(day(n))), ...over });
const ROLE_CLASS = { Lead: 'role-lead', Chief: 'role-chief', Builder: 'role-builder', Reviewer: 'role-reviewer', Owner: 'role-owner', Unattributed: 'role-unattributed' };

test('a series day may carry per-role numbers; bad ones are rejected', () => {
  assert.ok(validateCost(stacked(), NOW));
  const one = (roles) => stacked({ series: [...stacked().series.slice(0, 6), { ...stacked().series[6], roles }] });
  const good = stacked().series[6].roles;
  for (const roles of [null, [], { 'alice@host': good.Lead }, { Lead: { units: -1, unitsPerMerge: 1 } }, { Lead: { units: 1 } },
    { Lead: { units: 1, unitsPerMerge: 1, host: 'x' } }, { Lead: { units: 400, unitsPerMerge: 999 } }, JSON.parse('{"__proto__":{"units":1,"unitsPerMerge":1}}')])
    assert.equal(validateCost(one(roles), NOW), undefined, JSON.stringify(roles));
  assert.ok(validateCost(one({}), NOW), 'an empty roles object is an honest day without a split');
});

test('each day is a stack of role segments in a fixed order with one colour class per role', () => {
  const html = renderCostTile(validateCost(stacked(), NOW), NOW);
  const bars = html.match(/<g class="cost-day[^"]*"[\s\S]*?<\/g>/g);
  assert.equal(bars.length, 7);
  const order = [...bars[6].matchAll(/class="cost-seg (role-\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['role-builder', 'role-reviewer', 'role-chief', 'role-lead']);
  for (const cls of Object.values(ROLE_CLASS)) assert.match(html, new RegExp(`<span class="swatch ${cls}"`));
  assert.match(html, /cost-target/);  // the dashed target line stays
});

test('the legend names every role and the table fallback has per-role numbers for every day', () => {
  const html = renderCostTile(validateCost(stacked(), NOW), NOW);
  const legend = html.match(/<ul class="cost-legend"[\s\S]*?<\/ul>/)[0];
  for (const role of Object.keys(ROLE_CLASS)) assert.match(legend, new RegExp(`>${role}<`));
  const table = html.match(/<caption>Units per merge, last 7 days[\s\S]*?<\/table>/)[0];
  for (const role of Object.keys(ROLE_CLASS)) assert.match(table, new RegExp(`<th scope="col">${role}</th>`));
  const row = table.match(/<tr><td>2026-11-23<\/td>[\s\S]*?<\/tr>/)[0];
  assert.equal((row.match(/<td>/g) ?? []).length, 8);  // date, total, six roles
  assert.match(row, /<td>150.8<\/td>/);  // Lead 50% of 301.5
});

test('old files without per-role days still show the single total bar, no crash, no legend', () => {
  const html = renderCostTile(validateCost(sample(), NOW), NOW);
  assert.equal((html.match(/class="cost-bar/g) ?? []).length, 7);
  assert.doesNotMatch(html, /cost-seg|cost-legend/);
  assert.match(html, /<thead><tr><th scope="col">Date<\/th><th scope="col">Units per merge<\/th><\/tr><\/thead>/);
  const mixed = stacked({ series: [day(0), ...stacked().series.slice(1)] });  // one old day among stacked ones keeps a plain bar
  const m = renderCostTile(validateCost(mixed, NOW), NOW);
  assert.equal((m.match(/class="cost-bar/g) ?? []).length, 1);
  assert.match(m, /cost-legend/);
});

test('role colours are fixed tokens that pass 3:1 against the card in light and dark', () => {
  const css = readFileSync('site/style.css', 'utf8'), tokens = readFileSync('site/tokens.css', 'utf8');
  const lum = (hex) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const dark = tokens.slice(tokens.indexOf('prefers-color-scheme: dark'));
  const pick = (src, name) => src.match(new RegExp(`--ab-${name}:\\s*(#[0-9A-Fa-f]{6})`))[1];
  const tokenOf = { 'role-builder': 'bridge', 'role-reviewer': 'active', 'role-chief': 'external', 'role-lead': 'needs', 'role-owner': 'agent', 'role-unattributed': 'neutral' };
  const seen = new Set();
  for (const [cls, token] of Object.entries(tokenOf)) {
    assert.match(css, new RegExp(`\\.${cls}[^{]*\\{[^}]*var\\(--ab-${token}\\)`), cls);
    assert.ok(!seen.has(token)); seen.add(token);
    assert.ok(ratio(pick(tokens, token), pick(tokens, 'card')) >= 3, `${cls} light`);
    assert.ok(ratio(pick(dark, token), pick(dark, 'card')) >= 3, `${cls} dark`);
  }
  for (const theme of [tokens, dark]) assert.equal(new Set(Object.values(tokenOf).map((token) => pick(theme, token))).size, 6);
});

// Real cost.json from the fleet-counts branch after the Copilot producer shipped: legacy units are 0, a copilot object carries the usage.
const REAL = JSON.parse(readFileSync(new URL('./fixtures/cost-copilot.json', import.meta.url), 'utf8'));
const REAL_NOW = Date.parse('2026-12-03T02:30:00Z');
const realWith = (copilot) => ({ ...REAL, copilot, series: [...REAL.series.slice(0, 6), { ...REAL.series[6], copilot }] });

test('the real Copilot-bearing file validates and the tile headlines Copilot units per merge with the partial note', () => {
  const html = renderCostTile(validateCost(REAL, REAL_NOW), REAL_NOW);
  assert.match(html, />246.9<small>units per merge today across 176 merges, target 300 \(within the 300 target\)/);
  assert.match(html, /<p class="sub partial">partial: 4 of 5 VMs reporting<\/p>/);
  assert.doesNotMatch(html, /Claude Code and Codex units only|No usage recorded; Copilot cost not measured/);
  assert.match(html, /<td>2026-12-02<\/td><td>246.9<\/td>/);
  assert.match(html, /<td>2026-11-29<\/td><td>626.4<\/td>/);  // legacy days keep their numbers
  assert.match(html, /<td>2026-12-01<\/td><td>No usage recorded<\/td>/);  // neither source: a gap, not 0
  assert.equal((html.match(/class="cost-bar|class="cost-day/g) ?? []).length, 3);
});

test('a complete Copilot file has no partial note, and the headline never hides when partial', () => {
  const complete = { ...REAL.copilot, complete: true, incompleteVms: 0 };
  assert.doesNotMatch(renderCostTile(validateCost(realWith(complete), REAL_NOW), REAL_NOW), /partial/);
  assert.match(renderCostTile(validateCost(REAL, REAL_NOW), REAL_NOW), /246.9/);
});

test('Copilot byRole shows the roster roles and coordination share', () => {
  const byRole = { Builder: { ...REAL.copilot.byRole.Other, units: 1000, unitsPerMerge: 5.7, calls: 10 },
    Lead: { ...REAL.copilot.byRole.Other, units: 500, unitsPerMerge: 2.8, calls: 5 } };
  const split = renderCostTile(validateCost(realWith({ ...REAL.copilot, byRole }), REAL_NOW), REAL_NOW);
  assert.match(split, /<th scope="row">Builder<\/th><td>5.7<\/td><td>1000<\/td>/);
  assert.match(split, /33.3% of Copilot units/);
  assert.doesNotMatch(renderCostTile(validateCost(REAL, REAL_NOW), REAL_NOW), /<th scope="row">(Builder|Lead)</);
});

test('the Copilot object is validated field by field and unknown keys stay invalid', () => {
  const cp = REAL.copilot, role = cp.byRole.Other;
  const bad = [{ ...REAL, extra: 1 }, { ...REAL, copilot: { ...cp, host: 'x' } }, { ...REAL, copilot: { ...cp, complete: 'no' } },
    { ...REAL, copilot: { ...cp, unitsPerMerge: 999 } }, { ...REAL, copilot: { ...cp, units: NaN } }, { ...REAL, copilot: { ...cp, calls: 1.5 } },
    { ...REAL, copilot: { ...cp, vmsReporting: -1 } }, { ...REAL, copilot: { ...cp, aiCredits: null, aiCreditsPerMerge: 3 } },
    { ...REAL, copilot: null }, { ...REAL, copilot: { ...cp, byRole: { 'alice@host': role } } },
    { ...REAL, copilot: { ...cp, byRole: { Other: { ...role, host: 'x' } } } }, { ...REAL, copilot: { ...cp, byRole: [] } },
    realWith({ ...cp, extra: 1 }), { ...REAL, series: REAL.series.map((d, i) => i === 3 ? { ...d, copilot: { ...cp, host: 'x' } } : d) },
    { ...REAL, series: REAL.series.map((d, i) => i === 3 ? { ...d, extra: 1 } : d) },
    { ...REAL, series: REAL.series.map((d, i) => i === 6 ? { ...d, merges: JSON.parse('{"toString":null}') } : d) }];
  for (const value of bad) assert.equal(validateCost(value, REAL_NOW), undefined, JSON.stringify(value).slice(0, 120));
  assert.ok(validateCost({ ...REAL, copilot: { ...cp, aiCredits: 120.5, aiCreditsPerMerge: 0.7 } }, REAL_NOW));
});

test('legacy-only files still render with no partial note', () => {
  const html = renderCostTile(validateCost(sample(), NOW), NOW);
  assert.match(html, />300<small>units per merge today, target 300/);
  assert.doesNotMatch(html, /partial/);
});

test('the page builds from the real Copilot-bearing file and shows the number', () => {
  const html = build({ ...REAL, generatedAt: new Date(Date.now() - 60000).toISOString().replace(/\.\d+Z$/, 'Z') });
  const tile = html.match(/<section class="card cost"[\s\S]*?<\/section>/)[0];
  assert.match(tile, />246.9<small>/);
  assert.match(tile, /partial: 4 of 5 VMs reporting/);
});

const classesOf = (g) => [...g.matchAll(/class="cost-seg (role-\w+)"/g)].map((m) => m[1]);
const freshReal = () => ({ ...REAL, generatedAt: new Date(Date.now() - 60000).toISOString().replace(/\.\d+Z$/, 'Z') });

test('an older unattributed Copilot day is gray, labelled and never drawn as Builder', () => {
  const html = renderCostTile(validateCost(REAL, REAL_NOW), REAL_NOW);
  const today = html.match(/<g class="cost-day today"[\s\S]*?<\/g>/)[0];
  assert.deepEqual(classesOf(today), ['role-unattributed']);
  assert.doesNotMatch(html, /class="cost-bar today"/);
  assert.match(html, /<p class="sub">Copilot usage units per merged PR \(both repos\)<\/p>/);
  assert.match(html, /Role split not available yet/);
  assert.doesNotMatch(html, /coordination/);
  assert.match(html, /<th scope="row">Unattributed<\/th><td>246.9<\/td><td>43457<\/td>/);
  assert.doesNotMatch(html, /<th scope="row">(Builder|Lead|Chief|Reviewer)<\/th>/);
  assert.match(html, /<span class="swatch role-unattributed"/);
  assert.match(html, /Unattributed: sessions the roster could not attribute/);
  assert.doesNotMatch(html, /Other/);
  assert.match(html, /partial: 4 of 5 VMs reporting/);
});

test('a Copilot day with several roles draws each role colour and the coordination share', () => {
  const r = (units) => ({ ...REAL.copilot.byRole.Other, units, unitsPerMerge: Math.round(units / 176 * 10) / 10 });
  const byRole = { Builder: r(17600), Reviewer: r(8800), Chief: r(4400), Lead: r(8800), Owner: r(2000), Unattributed: r(1857) };
  const cp = { ...REAL.copilot, byRole };
  const html = renderCostTile(validateCost(realWith(cp), REAL_NOW), REAL_NOW);
  const today = html.match(/<g class="cost-day today"[\s\S]*?<\/g>/)[0];
  assert.deepEqual(classesOf(today), ['role-builder', 'role-reviewer', 'role-chief', 'role-lead', 'role-owner', 'role-unattributed']);
  for (const role of Object.keys(ROLE_CLASS)) assert.match(html, new RegExp(`<th scope="row">${role}</th><td>[\\d.]+</td><td>\\d+</td>`));
  assert.match(html, /30.4% of Copilot units/);
  assert.doesNotMatch(html, /Role split not available yet/);
  assert.doesNotMatch(html, /Other/);
});

test('no legacy jargon or Other label appears in any tile state', () => {
  const zero = sample({ units: 0, merges: 88, unitsPerMerge: 0, roles: {}, coordinationSharePct: null });
  for (const [cost, now] of [[sample(), NOW], [stacked(), NOW], [zero, NOW], [REAL, REAL_NOW], [sample(), NOW + 4 * 3600000]])
    assert.doesNotMatch(renderCostTile(validateCost(cost, now), now), /legacy|\bOther\b/i);
  assert.doesNotMatch(build(freshReal()), /legacy|\bOther\b/i);
});

test('an unsplit total bar is neutral gray, not the Builder colour', () => {
  const css = readFileSync('site/style.css', 'utf8');
  assert.match(css, /\.cost-bar\{fill:var\(--ab-neutral\)\}/);
  assert.doesNotMatch(css.match(/\.cost-bar[^}]*\}/g).join(''), /--ab-bridge/);
});
test('older-source unattributed roles also say the role split is not available', () => {
  const only = { Other: { units: 600, unitsPerMerge: 150 }, Unattributed: { units: 600, unitsPerMerge: 150 } };
  const html = renderCostTile(validateCost(sample({ roles: only, coordinationSharePct: 0 }), NOW), NOW);
  assert.match(html, /Role split not available yet/);
  assert.doesNotMatch(html, /coordination/);
  assert.match(html, /<th scope="row">Unattributed<\/th><td>300<\/td><td>1200<\/td>/);
  assert.doesNotMatch(html, /Other/);
});

test('zero-unit roster roles do not claim a split for unattributed usage', () => {
  for (const name of ['Other', 'Unattributed']) {
    const byRole = { [name]: REAL.copilot.byRole.Other, Builder: { ...REAL.copilot.byRole.Other, calls: 0, units: 0, unitsPerMerge: 0 } };
    const html = renderCostTile(validateCost(realWith({ ...REAL.copilot, byRole }), REAL_NOW), REAL_NOW);
    assert.match(html, /Role split not available yet/);
    assert.match(html, /Unattributed: sessions the roster could not attribute/);
    assert.doesNotMatch(html, /Other|coordination|<th scope="row">Builder/);
  }
});

test('Owner and mixed attribution buckets work with older-source rows and daily stacks', () => {
  const roles = { Owner: { units: 400, unitsPerMerge: 100 }, Other: { units: 400, unitsPerMerge: null },
    Unattributed: { units: 400, unitsPerMerge: 100 } };
  const series = sample().series.map((d) => withRoles(d, { Owner: 0.5, Other: 0.25, Unattributed: 0.25 }));
  const cost = sample({ roles, series }), html = renderCostTile(validateCost(cost, NOW), NOW);
  assert.match(html, /<th scope="row">Owner<\/th><td>100<\/td><td>400<\/td>/);
  assert.match(html, /<th scope="row">Unattributed<\/th><td>Data unavailable<\/td><td>800<\/td>/);
  assert.deepEqual(classesOf(html.match(/<g class="cost-day today"[\s\S]*?<\/g>/)[0]), ['role-owner', 'role-unattributed']);
  assert.doesNotMatch(html, /Other/);
  assert.equal(cost.roles.Other.units, 400);
});