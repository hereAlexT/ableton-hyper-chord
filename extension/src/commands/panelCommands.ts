// Browser panel: start the local server and open it in the default browser.

import type { Ctx } from "../chordTrack/liveTypes.js";
import { showMessage } from "../ui/dialogs.js";
import type { Panel } from "../ui/panelServer.js";

export function registerPanelCommands(context: Ctx, deps: { panel: Panel }): void {
  context.commands.registerCommand("hyperchord.openPanel", () => {
    void (async () => {
      try {
        // The browser opening is the feedback; a modal telling the user to open it is noise.
        await deps.panel.start();
        deps.panel.openInBrowser();
      } catch (error) {
        console.error("hyper-chord: panel failed:", error);
        await showMessage(context, "Can’t Open Panel", error instanceof Error ? error.message : String(error));
      }
    })();
  });

  for (const scope of ["MidiClip", "AudioClip", "MidiTrack", "AudioTrack"] as const) {
    context.ui
      .registerContextMenuAction(scope, "Open HyperChord Panel…", "hyperchord.openPanel")
      .catch((e) => console.error(`hyper-chord: could not register panel action on ${scope}:`, e));
  }
}
