# Agent App Finder

When **Browse apps** in the ChatGPT workspace agent builder stops at 100 entries, Agent App Finder loads additional directory pages if the workspace provides them. You can also look up an installed app by its exact app ID.

[Download Agent App Finder for Chrome or Edge](https://github.com/JGARROD140/agent-app-finder/releases/latest/download/agent-app-finder.zip)

## Install

1. Download and extract the ZIP. All the files are inside one folder named `agent-app-finder`. Keep that folder where you want the extension to live.
2. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge.
3. Turn on **Developer mode**, choose **Load unpacked**, and select the `agent-app-finder` folder that contains `manifest.json`.
4. Save any edits in the ChatGPT agent builder, reload that tab, and open **Browse apps**. To see how many entries loaded, open **Agent App Finder** from the browser’s Extensions menu.

## Find an app by ID

1. With the agent builder tab open, open **Agent App Finder** from the Extensions menu.
2. Enter the **App ID** and click **Queue ID**.
3. Save any edits in the builder, click **Reload builder** in the extension, and open **Browse apps** again.
4. Reopen the extension to see the lookup result. If the app is available, find it by name in **Browse apps** and click **Add** to attach it.

## Access and privacy

This independent extension reads the app directory on `chatgpt.com` using the workspace selected in your builder tab. A queued ID is stored in that tab for the current editor. ChatGPT controls which apps you can add and whether an app supports end-user or agent-owned accounts. Changes to the builder may affect compatibility.
