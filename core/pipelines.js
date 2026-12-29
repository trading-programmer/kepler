// Which runs are one pipeline to the owner. A workflow's runs share its name; Dependabot's do not: each update job carries a
// number ("nuget in /. - Update #3097751") and at times the packages ("npm_and_yarn in /web for lodash - Update #12"), so a
// mute of one held for that run alone. They are one pipeline per kind of package and folder.
const DEPENDABOT = /^([a-z][a-z0-9_-]*) in (\/.*?)(?: for .*)? - Update #\d+$/;

export const pipelineOf = (name) => { const m = DEPENDABOT.exec(name); return m ? `Dependabot: ${m[1]} in ${m[2]}` : name; };

// The same in SQL, for a column with a run's name (github_runs.name).
export function pipelineSql(name) {
  const job = `substr(${name}, 1, instr(${name}, ' - Update #') - 1)`;
  return `CASE WHEN ${name} GLOB '[a-z]*' AND instr(${name}, ' ') = instr(${name}, ' in /') AND instr(${name}, ' - Update #') > 0
    AND substr(${name}, instr(${name}, ' - Update #') + 11) GLOB '[0-9]*' AND substr(${name}, instr(${name}, ' - Update #') + 11) NOT GLOB '*[^0-9]*'
    THEN 'Dependabot: ' || substr(${job}, 1, instr(${job} || ' for ', ' for ') - 1) ELSE ${name} END`;
}
