// The app's name lives here only (plus manifest.webmanifest and the <title> in index.html).
// Storage keys below are deliberately name-neutral, so renaming never touches data.
export const APP_NAME = 'Mother Flame';

export const KEYS = {
  db: 'md-vault',            // IndexedDB database
  settings: 'vault.settings', // localStorage
  ui: 'vault.ui',
  icon: 'vault.icon',         // these two are also read by the inline script in index.html
  theme: 'vault.theme',
};

// prefilled in Settings, so a new device only needs its token
export const REPO = { owner: 'Yagamifyed', repo: 'mother-flame-vault', branch: 'main' };

export const INBOX = 'Inbox.md';
export const CALENDAR = 'System/Calendar.md';
// No questions, tasks or research topics for Stella or Claude here any more (Levin, 29 Nov 2026: "I don't want to ever
// prompt Stella via Motherflame. I never want to prompt Claude via Motherflame"): those lists live in Stella's folder,
// and Claude asks in a Claude chat. Mother Flame is his planner; the Lab only shows the work.
export const TELL_SMO = 'Lists/Tell Smo.md';   // things to tell Smo (cues Smo:, Smi:, Jasmin:); shown with Today
export const DAILIES = 'Lists/Dailies.md';     // daily habits: ticked for today, unticked again tomorrow; shown with Today
export const RULES = 'System/Filing rules.md';
export const THISWEEK = 'Lists/This week.md';
export const TASKS = 'Lists/General To-Do.md';
export const PEOPLE = 'Notes/People.md';
export const JOURNAL = 'Notes/Journal.md';
export const HEALTH = 'System/Health.md'; // written by Stella: his self-check, shown when Stella is tapped in the Lab
export const ACTIVITY = 'System/Activity.md';       // written by Stella: what's running, for the Lab
export const LAB = 'System/Lab.md';                 // written by Stella each hour: what got done lately, for the Lab's cards
export const SECTIONS = ['Lists', 'Notes', 'Trackers'];
export const HIDDEN = ['System', 'attachments'];
