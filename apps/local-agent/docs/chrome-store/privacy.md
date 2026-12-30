# Privacy notice for GAIA Code · Connect from chat

**Johnson Tech LLC** · Effective December 27, 2026 · [Privacy and support](mailto:contact@johnsontech.co)

Johnson Tech LLC publishes GAIA Code · Connect from chat. This notice covers the Chrome extension and explains how it shares data with the desktop bridge, your GAIA deployment and its configured model services. Installing the extension does not register an account with us or send us a copy of your tabs. We receive shared task data when we operate the service you connect to. If you connect to an independent deployment, its operator controls its own processing, storage and service providers.

This extension lets you share selected Chrome tabs with a paired GAIA Code task. Your desktop bridge connects to the GAIA Code server configured for your desktop. Check with your administrator which server and model provider process your tasks before sharing private content.

## What happens when you share

Both sharing methods start off in a new profile. Choose either in **Chrome access**.

- **Toolbar sharing** lets you click the extension on each tab you want to share. Chrome captures video from those tabs without audio. The extension creates screenshots from that video. You choose when to give the agent control in GAIA Code.
- **Connect from chat** asks for access to HTTPS sites and local pages on 127.0.0.1. While enabled, your desktop bridge checks for task requests. A direct request such as `Check my active Chrome tab` or an `@chrome` instruction lets the agent control one matching tab for that turn after any required approval. Chrome’s debugger captures screenshots of the selected tab and helps keep it rendering in the background.

The extension matches open tab addresses and titles in Chrome. A named request does not send the list of other tabs. On a desktop that allows discovery, asking to list or search open tabs can send the model eligible tab titles, site origins and temporary selection IDs. Titles may contain private information. The directory excludes URL paths, query strings and Chrome tab IDs. Each temporary ID expires within two minutes.

A request such as `List my open Chrome tabs` only lists tabs. Asking to search and select a tab or using `@chrome tabs` can let the model choose one tab to control.

By default the extension asks before using a new site. You can allow a request once, save an exact site or decline. **Allow for all sites** also allows future tab lists without another prompt. Your desktop and server rules still apply.

## What your task receives

Shared data can include the site origin, tab titles, viewport dimensions and screenshots, up to 4,000 characters of page text including off-screen text, and details of up to 48 page controls such as labels, roles and positions. Your paired client can display the shared page. GAIA Code can send observations and requested screenshots to the configured model provider to carry out your instructions.

The bridge handles task input such as clicks, scrolling, keys, text and selection of a shared tab. The extension applies input to the selected page. The website receives those actions through your existing session. The extension does not request your cookie database, microphone, tab audio or browsing history database.

Screenshots, titles, text and input can reveal names, addresses, messages, location, financial or health information and sign-in details. Some sensitive fields block capture, but detection is incomplete. Keep passwords, payment information and confidential content out of shared pages and task input. Share only content you are comfortable sending to the task and model. Use a separate Chrome profile for sensitive work and handle sign-in yourself.

## Storage and your choices

- The extension stores sharing preferences and remembered site origins in this Chrome profile. It keeps current tab selections in memory. Under **Saved sites**, remove individual sites. Turn off **Connect from chat** to clear saved sites, stop the listener and request removal of optional site permissions. Turn off **Toolbar sharing** to stop manual sharing.
- The separately installed native bridge uses its own local configuration and authentication key. It exchanges requests with the configured server using a desktop identifier and signed session messages. Removing the extension leaves the desktop registration and server configuration in place. Your administrator can retire them separately.
- GAIA Code keeps live browser frames and control state in memory. Task activity, page observations and model screenshots may persist in task history or file storage. Server and provider retention depends on your deployment. Ask your operator how to request access or deletion for stored runs, images and logs.
- Choose **Take over** to interrupt agent control or **Stop** to end sharing. Stopping preserves saved task history and changes already made on websites.

## Access, deletion and support

Saved preferences remain in your profile until you change them or remove the extension. Temporary selections expire or clear when the share ends. The extension does not maintain a separate archive of your screenshots. Removing it does not delete runs or copies already sent to your deployment or model service.

For help, information about a deployment we operate, or a request to access or delete data held by Johnson Tech LLC, email [contact@johnsontech.co](mailto:contact@johnsontech.co). Include the service name and approximate date. Keep passwords, pairing codes, keys and private page content out of your request. We may need to verify your identity. For independently operated servers, contact the administrator of that deployment directly. We cannot access or delete data stored solely by another operator.

## Limited use

Our use and transfer of data obtained through Chrome APIs complies with the Chrome Web Store User Data Policy, including its [Limited Use requirements](https://developer.chrome.com/docs/webstore/program-policies/limited-use). We use this information to provide and protect the tab-sharing feature. We do not sell it or use it for advertising, credit decisions, unrelated profiling or training general-purpose models. We restrict third-party transfers and human access to the uses that policy permits.
