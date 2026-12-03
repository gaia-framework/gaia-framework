const monitorGeometry = /^(\d+)(?:\/\d+)?x(\d+)(?:\/\d+)?([+-]\d+)([+-]\d+)$/;

function parseMonitor(line: string, index: number) {
  const fields = line.split(/\s+/);
  if (!/^\d+:$/.test(fields[0])) return null;

  // The monitor name may contain spaces. The geometry separates it from
  // the optional physical outputs (xrandr --setmonitor also accepts "none").
  for (let column = 2; column < fields.length; column++) {
    const geometry = monitorGeometry.exec(fields[column].replaceAll("+-", "-"));
    if (!geometry) continue;
    const label = fields.slice(1, column).join(" ");
    const name = label.replace(/^\+?\*?/, "");
    if (!name) return null;
    return {
      id: `display-${index + 1}`,
      deviceName: fields.slice(column + 1).join(" ") || name,
      primary: label.startsWith("*") || label.startsWith("+*"),
      x: Number(geometry[3]),
      y: Number(geometry[4]),
      width: Number(geometry[1]),
      height: Number(geometry[2]),
    };
  }
  return null;
}

export function parseXrandrMonitors(stdout: string) {
  const displays = stdout.split("\n")
    .map(line => line.trim())
    .filter(line => /^\d+:/.test(line))
    .map((line, index) => parseMonitor(line, index));
  // A partial layout would restrict actions to just the parsed monitors.
  // An empty result lets the X11 backend query the whole desktop via xdpyinfo.
  return displays.every(display => display !== null) ? displays : [];
}
