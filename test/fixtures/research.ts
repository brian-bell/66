export const researchQuestion = "Dig into the Node.js LTS release schedule and explain when Node.js 24 is supported.";
export const researchFollowup = "When does maintenance support begin?";
export const scheduleUrl = "https://raw.githubusercontent.com/nodejs/Release/main/schedule.json";
export const releasesUrl = "https://nodejs.org/en/about/previous-releases";
export const scheduleExcerpt = `"v24": { "start": "2025-05-06", "lts": "2025-10-28", "maintenance": "2026-10-20", "end": "2028-04-30", "codename": "Krypton" }`;
export const researchNote = "Node.js 24 moved into LTS on October 28, 2025. Maintenance begins October 20, 2026, and support ends April 30, 2028.";
export const researchReport = `Node.js 24 is an LTS release supported through April 30, 2028. [Official schedule](${scheduleUrl})\n\nIt entered LTS on October 28, 2025, and moves to maintenance on October 20, 2026. [2](${releasesUrl})`;
export const followupReport = `Maintenance support begins on October 20, 2026. [1](${scheduleUrl})`;

export const schedulePlan = { scope: "Node.js 24’s support schedule", parts: ["Support schedule"] };
export const scheduleExtract = JSON.stringify({ inScope: "yes", parts: schedulePlan.parts,
  findings: [{ part: schedulePlan.parts[0], text: researchNote, passage: scheduleExcerpt }] });
