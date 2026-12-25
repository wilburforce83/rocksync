// Only the findings for the current library scan are kept in the window.
export const tagIssues = {
  title: ["Missing title", "Rockbox may show the filename in place of the track title."],
  artist: [
    "Missing artist",
    "Artist browsing may fall back to Album Artist or show an untagged entry.",
  ],
  album: ["Missing album", "The track may be grouped with other untagged music."],
  albumArtist: [
    "Missing album artist",
    "Use a shared Album Artist across guest tracks or a compilation to keep the release together.",
  ],
  albums: [
    "Different album titles",
    "This folder may appear as several albums. Check the Album spelling on each track.",
  ],
  credits: [
    "Different album artists",
    "Check that all tracks on the same release share an Album Artist.",
  ],
  track: ["Missing track number", "Check the track number so the songs appear in playing order."],
  disc: ["Missing disc number", "Disc numbers help keep tracks from different discs in order."],
  duplicate: [
    "Repeated track number",
    "Several tracks share this number on the same disc. Check both track and disc numbers.",
  ],
  unreadable: [
    "Could not read tags",
    "Check the file and its format. No missing tags have been assumed.",
  ],
  year: ["Missing year", "Useful for browsing by year."],
  genre: ["Missing genre", "Useful for browsing by genre."],
  soloCredit: [
    "No album artist",
    "Optional for a single artist. Add it if you browse by Album Artist.",
  ],
} as const;
export type TagIssue = keyof typeof tagIssues;
export const optionalTag = (issue: TagIssue) =>
  issue === "year" || issue === "genre" || issue === "soloCredit";

export interface TagFinding {
  relativePath: string;
  folder: string;
  issues: TagIssue[];
  summary: string;
}

export interface TagReport {
  generationId: string;
  checked: number;
  skipped: number;
  findings: TagFinding[];
}

export interface TagProgress {
  current: number;
  total: number;
  path: string;
}
