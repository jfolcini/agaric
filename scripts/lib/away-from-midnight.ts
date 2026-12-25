// A test that runs as the day changes reads two days: its journal page is
// yesterday's, or its "today" is not the app's. A test run that could still be
// going at midnight (a CI job is cut off well within 90 minutes) runs two hours
// west of UTC instead. What the runner starts inherits it: workers, browsers,
// the bridge.
const now = new Date()
if (now.getHours() * 60 + now.getMinutes() >= 22 * 60 + 30) process.env['TZ'] = 'Etc/GMT+2'
