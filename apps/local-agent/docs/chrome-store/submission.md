# Chrome Web Store submission notes

These draft answers describe the combined extension. Confirm them against the final ZIP and deployed services before submitting any [privacy declarations](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy).

## Single purpose

Let a paired GAIA Code task inspect and interact with Chrome tabs that the user shares through the desktop bridge.

## Permission explanations

| Permission | Why the extension needs it |
| --- | --- |
| `activeTab` | A click or assigned shortcut gives temporary access to that tab for manual sharing without persistent site access. |
| `tabCapture` | Obtain a video-only stream for each manually selected tab. The extension sends individual page frames and requests no audio. |
| `offscreen` | A local document consumes the tab stream and produces JPEG frames when the tab is in the background. |
| `tabGroups` | Label a temporary group of selected tabs and indicate which the agent controls. Existing groups and pinned tabs keep their placement. |
| `scripting` | Run the packaged page adapter in the selected document to read text and controls and to apply approved input. |
| `nativeMessaging` | Exchange requests and results with the separately registered desktop host, which authenticates to the configured GAIA server. |
| `debugger` | A chat request starts without a toolbar click. Attach to the selected tab to keep its surface rendering in the background and capture its viewport. Detach when sharing ends. |
| `storage` | Save the two sharing switches, the chat approval mode and exact site choices in this Chrome profile. |
| `alarms` | Retry the native listener after disconnection while chat access is enabled. |
| Optional `https://*/*` | Match an open site or title locally when a paired user names a tab from chat. The site is unknown at install time. Read and interact with a selected page, subject to desktop, server and user approvals. A directory request shares eligible tab titles and sites. |
| Optional `http://127.0.0.1/*` | Support the same chat features for local development pages. Each loopback origin must be permitted explicitly. |

Chrome requests both optional patterns together when the user enables chat. The extension has no required host permissions or always-running content scripts.

## Remote code and review scope

**Proposed response — No remotely hosted executable code.** All page, worker, capture and approval logic ships inside the ZIP. `share.js` injects the local `interact` function from `page.js` with structured arguments. The host can send a read, click, scroll, text input, key or selection of a tab already in the shared set. The agent can issue successive inputs. The extension accepts no scripts, flow programs or caller-specified debugger commands. The `fetch` in `chat.js` converts a local JPEG data URL for resizing.

Expose this protocol to reviewers. Google's [MV3 rules](https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements) restrict interpreters of complex remote instructions. The debugger exception is narrow. The packaged page adapter runs through `scripting`, so review it separately. A local Chrome load only demonstrates technical acceptance of the package.

## Data use and certifications

Start with **Website content** for screenshots, text and controls, **Web history** for tab titles, origins, local URL matching and saved sites, and **User activity** for tab selections and task input. The extension never requests the history API. Include processing that stays on the device.

Check all other applicable categories with the operator, including identifiers, personal communications and any sensitive information that might appear in the pages, titles, inputs or logs. The extension makes no explicit cookie or location API request. A capture may still reveal account details, messages, addresses, health, payment or authentication information. Detection of sensitive fields cannot rule that out. Retain only the data needed for this feature.

Verify the following before certifying compliance.

- Public policy, homepage and pre-install disclosures match actual user-facing behavior and explain the role of the paired client and model. See Google's [disclosure requirements](https://developer.chrome.com/docs/webstore/program-policies/disclosure-requirements).
- Production bridge connections use HTTPS. Use HTTP loopback only for synthetic local tests. Confirm the protection of saved origins in the Chrome profile and of task history, logs, images, backups and provider data at rest. The extension restricts `chrome.storage.local` to trusted contexts and applies no separate encryption to saved sites. See [secure handling guidance](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq).
- Review actual provider terms, training policies, operator access, transfers, logging, retention and deletion. The publisher must be able to make the [Limited Use commitments](https://developer.chrome.com/docs/webstore/program-policies/limited-use), including restrictions on human access and unrelated uses, before making an affirmative statement.

## Test instructions for reviewers

Supply accessible URLs for the [review demo](demo.md) and [desktop setup](../chrome.md) in the [Test instructions tab](https://developer.chrome.com/docs/webstore/cws-dashboard-test-instructions). If a full deployment requires login, provide a disposable, restricted account privately in the dashboard. Use no production keys or customer data.

1. Install in a fresh Chrome 116+ profile on Windows or macOS. Open **Chrome access** under extension options. Both switches should be off. Click **Copy ID**. Clicking the toolbar action before enabling it should bring you back to settings.
2. Follow the local demo instructions with that ID. The native host is a separate installation. Open only synthetic test pages in the review profile.
3. Enable **Toolbar sharing**. Click the action on the demo tab. After the demo reports that the share is connected, type `toolbar` in its terminal. Check the verified heading and automatic close. Share again and click the action a second time to stop manually. Confirm that a later read cannot use the stopped share.
4. Enable **Connect from chat** and accept Chrome's site prompt. Keep **Ask before using a new site**. When the listener connects, type `chat` in the terminal. Decline and verify the tab stays unshared. Repeat and choose **Allow once**. Check that the selected tab is readable for the request and the next request prompts again.
5. Choose **Allow for this site**. Verify the origin in **Saved sites**. Remove it and confirm a new request prompts again. Switch off chat to clear saved sites and release optional permissions. Switch off toolbar sharing separately.
6. Follow the demo cleanup steps. For a full paired test, send a direct instruction such as `@chrome "Field notes" Read the heading.` using a unique approved test tab. Observe one-turn control and check **Take over** and **Stop**. A directory requires enabling the broader HTTPS policy in the disposable setup.
