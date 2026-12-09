// The platforms 2to2 is released for. Their names appear in release file names (2to2-<platform>[.exe]) and in the
// release manifest, so they are part of the contract with the install scripts and `2to2 upgrade`.

export const PLATFORMS = Object.freeze([
  { name: 'windows-x64', extension: '.exe' },
  { name: 'darwin-arm64', extension: '' },
  { name: 'darwin-x64', extension: '' },
  { name: 'linux-x64', extension: '' },
  { name: 'linux-arm64', extension: '' },
]);

export const PLATFORM_NAMES = Object.freeze(PLATFORMS.map(platform => platform.name));

/** The release file name of a platform's binary, e.g. 2to2-windows-x64.exe. */
export function binaryFileName(platformName) {
  const platform = PLATFORMS.find(candidate => candidate.name === platformName);
  if (!platform) throw new Error(`Unknown platform "${platformName}".`);
  return `2to2-${platform.name}${platform.extension}`;
}

const OS_NAMES = { win32: 'windows', darwin: 'darwin', linux: 'linux' };
const ARCH_NAMES = { x64: 'x64', arm64: 'arm64' };

/**
 * The release platform for a Node/Bun `process.platform` and `process.arch`, or null when 2to2 is not released for
 * it. Windows on ARM64 gets windows-x64, which it runs under emulation.
 */
export function platformName(platform = process.platform, arch = process.arch) {
  const os = OS_NAMES[platform];
  if (os === 'windows' && arch === 'arm64') return 'windows-x64';
  const cpu = ARCH_NAMES[arch];
  if (!os || !cpu) return null;
  const name = `${os}-${cpu}`;
  return PLATFORM_NAMES.includes(name) ? name : null;
}
