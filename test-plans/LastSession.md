# LastSession test plan

**Source:** [`tests/LastSession.spec.ts`](../tests/LastSession.spec.ts) · **Cases:** 3

| Test                                                                             | What it checks                                                                                                                                           |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A page that is loaded again starts empty, and its notice brings the session back | The notice after a reload, its close button, and `Restore Previous Session` in the File menu                                                             |
| A new window asks, and lists the sessions that were open                         | A session that another window shows is not offered. After both windows close, both are listed, and the chosen one comes back with its channel and region |
| Start new is remembered, and the preference brings the session back again        | `Do not ask again` with `Start new`, and the preference `Always restore`                                                                                 |

Not covered: a tab that the browser unloaded by itself, the desktop app, and servers with sign-in.
