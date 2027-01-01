# LastSession test plan

**Source:** [`tests/LastSession.spec.ts`](../tests/LastSession.spec.ts) · **Cases:** 9

| Test                                                                             | What it checks                                                                                                                                           |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A page that is loaded again starts empty, and its notice brings the session back | The notice after a reload, its close button, and `Restore Previous Session` in the File menu                                                             |
| The session comes back with its channel map                                      | Turn on the map, wait for the copy of the session, load the page again, and restore the session.                                                         | The map is on with the same channels, and the selected channel is the same. |
| A new window asks, and lists the sessions that were open                         | A session that another window shows is not offered. After both windows close, both are listed, and the chosen one comes back with its channel and region |
| Start new is remembered, and a session that was refused is not offered again     | `Do not ask again` with `Start new`. With `Always restore`, the refused session does not come back by itself, but from Recently Closed                   |
| A session that ended soon after its restore comes back only after a question     | With `Always restore`, close the page a few seconds after a restore, without telling it. The next window asks                                            |

The other cases: a window closed by mistake, the question before leaving a page, and two with a sign-in.

Not covered: a tab that the browser unloaded by itself, the desktop app, and servers with other files (`files_id`, which the unit tests check).
