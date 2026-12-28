import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from "electron";
import type { WindowCommand } from "../shared/ipc";

// Commands always go through the same UI state and approval checks as toolbar clicks.
export function installMenu(window: BrowserWindow) {
  const mac = process.platform === "darwin";
  const command = (
    label: string,
    id: WindowCommand,
    accelerator?: string,
  ): MenuItemConstructorOptions => ({
    label,
    id,
    accelerator,
    click: () => {
      if (!window.isDestroyed()) window.webContents.send("window:command", id);
    },
  });
  const about = command("About RockSync", "about");
  const settings = command("Settings…", "settings", "CmdOrCtrl+,");
  const separator: MenuItemConstructorOptions = { type: "separator" };
  const template: MenuItemConstructorOptions[] = [];
  if (mac)
    template.push({
      label: "RockSync",
      submenu: [
        about,
        separator,
        settings,
        separator,
        { role: "services" },
        separator,
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        separator,
        { role: "quit" },
      ],
    });
  template.push(
    {
      label: "File",
      submenu: [
        command("Choose Library…", "library", "CmdOrCtrl+O"),
        command("Scan Library", "scan", "CmdOrCtrl+R"),
        command("Check Library Tags…", "tags", "CmdOrCtrl+Shift+M"),
        command("Organise Albums…", "organise", "CmdOrCtrl+Shift+O"),
        command("Refresh Devices", "refresh", "CmdOrCtrl+Shift+R"),
        separator,
        command("Review Changes…", "review", "CmdOrCtrl+Shift+Return"),
        separator,
        ...(mac ? [] : [settings, separator]),
        { role: mac ? "close" : "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        separator,
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
        separator,
        command("Find in Pane", "find", "CmdOrCtrl+F"),
      ],
    },
    {
      label: "View",
      submenu: [
        command("Synchronisation", "workbench", "CmdOrCtrl+1"),
        command("Playlists", "playlists", "CmdOrCtrl+2"),
        separator,
        command("Switch Pane", "switch", "F6"),
        command("Centre Divider", "centre"),
        separator,
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        separator,
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        command("RockSync Help", "help", "CmdOrCtrl+H"),
        command("Keyboard Shortcuts", "shortcuts", "CmdOrCtrl+/"),
        ...(mac ? [] : [about]),
      ],
    },
  );
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
