# LastSession test plan

**Source:** [`tests/LastSession.spec.ts`](../tests/LastSession.spec.ts) · **Cases:** 4

| Test                                                                             | What it checks                                                                                                                                           |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A page that is loaded again starts empty, and its notice brings the session back | The notice after a reload, its close button, and `Restore Previous Session` in the File menu                                                             |
| The session comes back with its channel map                                      | Turn on the map, wait for the copy of the session, load the page again, and restore the session.                                                         | The map is on with the same channels, and the selected channel is the same. |
| A new window asks, and lists the sessions that were open                         | A session that another window shows is not offered. After both windows close, both are listed, and the chosen one comes back with its channel and region |
| Start new is remembered, and the preference brings the session back again        | `Do not ask again` with `Start new`, and the preference `Always restore`                                                                                 |

Not covered: a tab that the browser unloaded by itself, the desktop app, and servers with sign-in.
