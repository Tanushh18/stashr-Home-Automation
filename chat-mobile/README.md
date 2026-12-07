# Stashr Chat for Android

A separate Android app named **Stashr Chat**. It opens directly to the public guest chat route (`/chat`) in a dedicated full-screen WebView; it is not embedded in the main Stashr app and does not show the Stashr sign-in screen.

- Package: `com.tanush.stashr.chat`
- Chat URL: `https://stashr.tanush.qd.je/chat?new=1`
- Chat history and guest access are provided by the Stashr Chat website/API.
- Android back navigation stays inside the chat when possible.

Builds are published by `.github/workflows/stashr-chat-apk.yml` as a GitHub Release and Actions artifact.
