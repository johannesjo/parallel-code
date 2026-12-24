# Phone access

Follow your agents and answer them from a phone. On the desktop, **Connect phone** shows a QR code and a connection link; the phone UI then works in any mobile browser on the same Wi-Fi or through [Tailscale](https://tailscale.com/). Terminal output and replies travel directly between your phone and your computer; push notifications carry only the task name and its ID.

## Paired phones

A phone that enters the PIN shown in **Connect phone** is paired: it can reply to agents and create tasks. Until then it can only watch. In the browser, a chat still shows what the agent asks, including the change it wants to make, but offers **Enable replies** in place of the answers; that button asks for the PIN and then returns to the chat. **Connect phone** lists every paired phone with a name taken from its browser (for example "iPhone · Safari"; the Android app shows as "Android app"), the date it was paired, and whether it is connected now. Phones paired before this list existed show as "Phone" without a date. A phone that did not choose **Keep this device authenticated** is marked as paired until the app restarts.

**Revoke** ends one phone's access at once: its open connection closes, its pairing stops working, and it no longer receives notifications. Revoking also replaces the QR code's connection link, so the revoked phone cannot keep watching through the old link. Your other paired phones stay paired; phones that only watch without pairing need to scan the new QR code. To use the revoked phone again, scan the QR code and pair it with a new PIN. **Disconnect** still revokes every phone and stops phone access.

## Keep the computer awake

When the computer sleeps, agents pause and the phone loses it. Turn on **Keep this computer awake while agents work or a phone is connected** in **Connect phone** or under **Settings → General**. It is off by default and works on macOS, Linux and Windows. While an agent runs or phone access is on, Parallel Code keeps the computer from sleeping on its own; the screen may still turn off. Closing a laptop lid may still put it to sleep, depending on the operating system and its power settings.

## Project chat

Each project's **Project chat** is pinned above the tasks under its own heading, named by its project, with the last line it wrote and how many messages wait for it. Opening it shows the conversation, as on the desktop. A paired phone can send it messages, answer what it asks and stop it.

Send ideas as they come, also while Project chat works. What you ask for in one starts at once, as from the desktop ([which tasks wait](kanban.md#which-tasks-start-at-once-and-which-wait-for-you)).

While Project chat works or is not running, your messages wait on your computer, together with [what you queued there](kanban.md#sending-while-project-chat-works), and then go out as one message. A line above the message box says how many wait and why. To get them through sooner, stop the turn. **Keep Project chat running**, on by default on the desktop, lets it run whenever Parallel Code is open, from the first time you open Project chat in that project.

Where Project chat runs in the terminal view on the desktop, the phone shows its terminal instead, and the keys below the message box reach it, to answer what it asks. After you send there, the phone says whether Project chat got the message or why it waits.

The line under the header counts what needs you, what is ready to review, what is proposed and what runs, as [on the desktop](kanban.md#open-tasks). Tap it to unfold the whole list over the conversation. A task opens with a tap, and you answer it there. Start, change or dismiss proposals on your computer, or tell Project chat to start them. Notes proposed for the project memory show only on your computer.

Project chat is listed while it is in use: a message went to it within the last day, a message waits for it, or it asks you something. When Project chat flags a decision it asked in its reply, it shows as **Needs input** with that question in place of its last line, until you send it a message or it starts a new turn.

The Android app lists Project chat among the tasks and opens the same conversation. It shows neither that list nor what waits, so it does not send a message that would have to wait: it says why and keeps your text.

## Android app

On Android, the native app adds agent notifications that need no HTTPS setup, a home-screen widget, and voice input.

1. On your phone, install [Parallel Code from Google Play](https://play.google.com/store/apps/details?id=com.parallelcode.phone).
2. In the app, scan the QR code from **Connect phone** or paste its link, then enter the desktop PIN to enable replies. If the scanner does not open, or the app closes when you start it, paste the link.

On Android 17 and later, Android blocks apps from other devices on your Wi-Fi until you allow it. The app asks for that access once it is linked to your computer's Wi-Fi address; without it the app stays on **Reaching your computer…**. If you declined, tap **Allow access** on that screen. The app does not ask when it is linked through a Tailscale address. Version 0.2.0 does not ask at all: on Android 17, link that version through Tailscale.

Google Play keeps the app up to date. A copy you installed from an APK file instead checks GitHub for a newer release once a day; you can turn that off under **Settings → About**.

Once connected, the app remembers both your computer's Wi-Fi and Tailscale addresses. When you leave home Wi-Fi, turn on Tailscale on the phone and tap **Use Tailscale** at the top of the task list to keep following your agents; **Use Wi-Fi** switches back. PIN pairing carries over. If your computer is on the network twice, for example over Wi-Fi and Ethernet, the app tries its other address by itself when the one it uses stops answering. If **Connect phone** shows the Tailscale option as unavailable, it says why, for example **Logged out** with a **Log in** link to Tailscale's login page.

Its notifications come from your computer over the same connection as the app, so the phone has to be able to reach your computer, on the same Wi-Fi or through Tailscale. Turning them on keeps a quiet notification visible while the app watches in the background.

## Phone notifications

Paired phones can receive a notification when a running task changes to **Needs input**, including while the phone is locked or the phone app is closed. Tap the notification to open that task. Parallel Code must remain running on your computer with phone access enabled, and both devices need internet access for push delivery.

1. Open the phone UI over **HTTPS**. The ordinary Wi-Fi and Tailscale IP links use HTTP and cannot enable browser push. One option is [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve): with both devices on your tailnet, run `tailscale serve --bg http://127.0.0.1:7777` on your computer (use the port shown in **Connect phone**, normally `8777` in development). Follow Tailscale's HTTPS setup prompts.
2. Copy the connection link from **Connect phone** and replace its `http://IP:PORT` part with the HTTPS address printed by Serve, keeping `?token=…`. Open that link on your phone and authorize it with the desktop PIN. Choose **Keep this device authenticated** to retain notifications across computer restarts.
3. On iPhone/iPad (iOS/iPadOS 16.4 or later), use **Add to Home Screen**, then open the app from that icon and authorize it there if asked. [Apple requires a Home Screen web app for Web Push](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).
4. In **Your tasks → Task notifications**, tap **Enable notifications** and allow notifications when your phone asks. You can turn them off in the same place. Revoking a phone, or disconnecting all phones, on the desktop removes their notifications too.

Notifications show the task name and a request for input; terminal output and connection credentials are not included. Opening a task still requires a connection to your computer. A different HTTPS proxy can also be used at the origin root; it must preserve the original `Host` header and forward WebSockets.
