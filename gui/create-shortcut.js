const { exec } = require('child_process');
const path = require('path');

const rootDir = path.join(__dirname, '..');
const shortcutPath = path.join(rootDir, 'Mojimon Server Control.lnk');
const targetPath = path.join(rootDir, 'gui', 'dist', 'mojimon-server-gui-win32-x64', 'mojimon-server-gui.exe');
const workingDir = rootDir;

// PowerShell script command
const psCommand = `powershell -NoProfile -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${shortcutPath}');$s.TargetPath='${targetPath}';$s.WorkingDirectory='${workingDir}';$s.Save()"`;

exec(psCommand, (err) => {
  if (err) {
    console.error('Failed to create shortcut:', err);
    process.exit(1);
  } else {
    console.log('Shortcut created successfully at:', shortcutPath);
    process.exit(0);
  }
});
