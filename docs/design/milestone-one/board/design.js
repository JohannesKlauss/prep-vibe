/* Campaign sample, artboard presets, and component specifications. */
(() => {
  const opening =
    "The dock lights return in pairs. The custodian greets the crew over a speaker but does not open the gallery door.";

  const scene =
    "The relay repeats a status report from a sealed gallery. Ask each character what they expect the station to have saved for them.";

  const draft = "The recording says their names.";
  const npcLink = "[[NPCs/Relay Custodian|Relay Custodian]]";
  const galleryLink = "[The Relay Gallery](../Rooms/The%20Relay%20Gallery.md)";

  const sessionText = [
    "# Signal at Glass Station",
    "",
    "## Scene",
    scene,
    "",
    "## Opening Beat",
    opening,
    "",
    draft,
    "",
    "## The Relay Gallery",
    "Ask " +
      npcLink +
      " what the red clock measures, then let the crew decide who enters " +
      galleryLink +
      " first.",
    "",
    "The status lamps hold blue until someone speaks. Then the report starts again, this time in the voice of the last person through the door.",
    "",
    "## After the Broadcast",
    "Give the crew a moment to compare what they heard. The recording ends at a different word for each listener.",
    "",
    "Leave the final decision with the crew. If they take the recording, ask who keeps it and what they intend to do with it.",
    "",
    "## Departure",
    "Before the crew undocks, let the station call once over the open channel. Wait for someone to answer.",
    "",
    "If nobody answers, the red clock goes quiet. Ask what each character leaves behind in the last intact station log.",
    "",
    "Write down what the crew takes with them and which questions they leave for the next session.",
    "",
  ].join("\n");

  const notes = {
    session: {
      title: "Signal at Glass Station",
      folder: "Sessions",
      type: "Session",
      text: sessionText,
    },
    custodian: {
      title: "Relay Custodian",
      folder: "NPCs",
      type: "NPC",
      text: [
        "# Relay Custodian",
        "",
        "## At a glance",
        "The custodian speaks to the crew over a speaker outside the gallery.",
        "",
        "## Role",
        "Station caretaker.",
        "",
        "## Wants",
        "Someone to witness the last broadcast.",
        "",
        "## Notes",
        "",
      ].join("\n"),
    },
    gallery: {
      title: "The Relay Gallery",
      folder: "Rooms",
      type: "Location",
      text: [
        "# The Relay Gallery",
        "",
        "## First impression",
        "A dark gallery with a red clock and blue status lamps.",
        "",
        "## Features",
        "A sealed door and a relay playing the same status report.",
        "",
        "## Complications",
        "The custodian keeps the gallery door closed.",
        "",
      ].join("\n"),
    },
    departure: {
      title: "Departure Log",
      folder: "Notes",
      type: "General",
      text: "# Departure Log\n\n",
    },
  };

  const groupTypes = { NPC: "NPCs", Location: "Rooms", General: "Notes", Session: "Sessions" };
  const groups = ["Sessions", "NPCs", "Rooms", "Notes"];

  const templates = {
    NPC: ["At a glance", "Role", "Wants", "Notes"],
    Location: ["First impression", "Features", "Complications"],
    General: [],
  };

  const voice = { title: "Voice Archive", folder: "Rooms", type: "Location" };
  const relativeMissing = "[The Relay Gallery](../Notes/The%20Relay%20Gallery.md)";
  const wikiMissing = "[[Rooms/Departure Log|Departure Log]]";
  const wikiAmbiguous = "[[Relay Custodian]]";
  const relativeAmbiguous = "[Relay Custodian](../NPCs/RELAY%20CUSTODIAN.md)";

  const states = {
    writing: [{ label: "Formatted draft" }],
    source: [
      { label: "Markdown source", mode: "source", selection: "draft" },
      { label: "Formatted selection", selection: "draft" },
    ],
    narrow: [
      { label: "Rail hidden", size: [760, 760], rail: false },
      { label: "Rail shown", size: [760, 760], rail: true },
      { label: "Medium rail", size: [1040, 820] },
    ],
    folder: [
      { label: "Open a folder", folder: "closed" },
      { label: "Folder chooser", folder: "closed", overlay: "folder" },
      { label: "Empty folder", folder: "empty" },
      { label: "Access error", folder: "error" },
    ],
    picker: [
      { label: "Existing matches", typed: "Relay", overlay: "picker" },
      { label: "No matches", typed: "Voice Archive", overlay: "picker" },
      { label: "Dismissed", typed: "Voice Archive" },
    ],
    creation: [
      { label: "Choose Location", typed: "Voice Archive", overlay: "picker", active: 1 },
      { label: "Linked in draft", voice: true, linked: true },
      { label: "Voice Archive template", note: "voice", voice: true },
      { label: "Duplicate path", typed: "Voice Archive", voice: true, overlay: "duplicate" },
    ],
    following: [
      { label: "Caret at resolved link", selection: "npc" },
      { label: "Followed note", note: "custodian", followed: true },
      { label: "Returned to selection", selection: "npc-selection", scroll: 148 },
    ],
    lookup: [
      { label: "Matching titles and paths", overlay: "lookup", query: "Relay" },
      { label: "Empty result", overlay: "lookup", query: "Voice Archive" },
      { label: "Cancelled", selection: "draft" },
    ],
    previews: [
      { label: "Resolved", selection: "npc", overlay: "preview", preview: npcLink },
      { label: "Document context menu", selection: "npc", overlay: "context", preview: npcLink },
      {
        label: "Unresolved relative",
        extraLink: relativeMissing,
        overlay: "preview",
        preview: relativeMissing,
      },
      {
        label: "Unresolved wiki",
        extraLink: wikiMissing,
        overlay: "preview",
        preview: wikiMissing,
      },
      {
        label: "Ambiguous wiki",
        extraLink: wikiAmbiguous,
        extra: "wiki",
        overlay: "preview",
        preview: wikiAmbiguous,
      },
      {
        label: "Ambiguous relative",
        extraLink: relativeAmbiguous,
        extra: "relative",
        overlay: "preview",
        preview: relativeAmbiguous,
      },
    ],
    recovery: [
      { label: "Saving", save: "pending" },
      { label: "Save failed", save: "failed" },
      { label: "External change", save: "conflict", overlay: "conflict" },
    ],
    appearance: [
      { label: "Settings menu", overlay: "menu" },
      { label: "Dark sheet", overlay: "appearance" },
      { label: "Daylight sheet", overlay: "appearance", tone: "daylight" },
      { label: "Daylight workspace", tone: "daylight" },
    ],
  };

  const roles = [
    ["Writing canvas", "canvas"],
    ["Window chrome", "chrome"],
    ["Notes rail", "rail"],
    ["Elevated surface", "elevated"],
    ["Main ink", "ink"],
    ["Secondary ink", "secondary"],
    ["Control outline", "divider"],
    ["Selection", "selection"],
    ["Link", "link"],
    ["Focus", "focus"],
    ["Warning", "warning"],
    ["Error", "error"],
  ];

  window.PrepVibeDesign = {
    notes,
    states,
    groups,
    groupTypes,
    templates,
    voice,
    draft,
    npcLink,
    galleryLink,
    roles,
    external: "The recording says their names in reverse order.",
  };
})();
