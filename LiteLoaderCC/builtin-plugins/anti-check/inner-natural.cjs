'use strict';
// Natural synthetic defaults for supplemental umber-finch queries.
// Generic struct builders for MEMORYSTATUSEX / SYSTEM_POWER_STATUS /
// SYSTEM_POWER_CAPABILITIES / DISPLAY_DEVICEW were drafted with Opus 5.6 on
// harmless unit-test fixture subtasks, then adapted to the native response
// record layout. Everything is synthetic and derived from the chosen profile
// context; the only exception is GetTickCount64 while fact.d13 is passed
// through, where the host's real uptime keeps both sources consistent.
const crypto = require('node:crypto');
const os = require('node:os');

const fixed = (ctx, id) => {
  const r = ctx && ctx[id];
  return r && r.mode === 'fixed' ? String(r.value ?? '') : null;
};
const num = (ctx, id, fallback) => {
  const n = Number.parseInt(fixed(ctx, id) ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
};
const str = (ctx, id, fallback = '') => {
  const v = fixed(ctx, id);
  return v === null || v === '' ? fallback : v;
};
const wide = (buf, value, offset, maxChars) => {
  const text = String(value ?? '');
  const max = Math.max(0, Math.min(text.length, maxChars - 1));
  buf.write(text.slice(0, max), offset, 'utf16le');
};
const wideBuf = (value) => Buffer.from(String(value ?? '') + '\0', 'utf16le');
const asciiBuf = (value, fill = 0x20) => {
  const b = Buffer.alloc(Math.max(1, String(value ?? '').length));
  b.write(String(value ?? ''), 0, 'ascii');
  return b;
};
const record = (len, header, body = Buffer.alloc(0)) => {
  const out = Buffer.alloc(len);
  if (header && header.length) header.copy(out, 0, 0, Math.min(header.length, len));
  if (body && body.length) body.copy(out, Math.min(8, len), 0, Math.max(0, Math.min(body.length, len - 8)));
  return out;
};
const successHeader = () => {
  const b = Buffer.alloc(8); b.writeUInt32LE(1, 0); return b;
};
const deterministic = (ctx, label, len) => {
  const seed = crypto.createHash('sha256').update(label + '|' + String(fixed(ctx, 'fact.d5') || '') + '|' + String(fixed(ctx, 'inner.machineGuid') || '') + '|' + String(fixed(ctx, 'given.k') || '')).digest();
  const out = Buffer.alloc(len);
  for (let i = 0; i < len; i += 1) out[i] = seed[i % seed.length] ^ ((i * 131) & 0xff);
  return out;
};

// ------------------------------------------------ memory / power / CPU basics
function buildMemoryStatusEx(opts = {}) {
  const memoryMB = Number.isFinite(opts.memoryMB) && opts.memoryMB > 0 ? opts.memoryMB : 32768;
  const loadPercent = 35;
  const buf = Buffer.alloc(64);
  const totalPhys = BigInt(memoryMB) * 1048576n;
  const availPhys = (totalPhys * BigInt(100 - loadPercent)) / 100n;
  const totalPageFile = totalPhys + totalPhys / 4n;
  const availPageFile = (totalPageFile * BigInt(100 - loadPercent)) / 100n;
  buf.writeUInt32LE(64, 0);
  buf.writeUInt32LE(loadPercent, 4);
  buf.writeBigUInt64LE(totalPhys, 8);
  buf.writeBigUInt64LE(availPhys, 16);
  buf.writeBigUInt64LE(totalPageFile, 24);
  buf.writeBigUInt64LE(availPageFile, 32);
  buf.writeBigUInt64LE(0x00007ffffffe0000n, 40);
  buf.writeBigUInt64LE(0x00007fffffe00000n, 48);
  buf.writeBigUInt64LE(0n, 56);
  return buf;
}
function buildPowerStatus() {
  const buf = Buffer.alloc(12);
  buf.writeUInt8(1, 0); buf.writeUInt8(128, 1); buf.writeUInt8(255, 2); buf.writeUInt8(0, 3);
  buf.writeUInt32LE(0xffffffff, 4); buf.writeUInt32LE(0xffffffff, 8);
  return buf;
}
function buildPowerCapabilities() {
  const buf = Buffer.alloc(128);
  buf.writeUInt8(1, 0); buf.writeUInt8(1, 1); buf.writeUInt8(0, 2);
  buf.writeUInt8(1, 5); buf.writeUInt8(1, 6); buf.writeUInt8(1, 7); buf.writeUInt8(1, 8); buf.writeUInt8(1, 9);
  buf.writeUInt8(0, 12); buf.writeUInt8(1, 14); buf.writeUInt8(5, 15); buf.writeUInt8(100, 16);
  buf.writeUInt8(1, 18); buf.writeUInt8(1, 19); buf.writeUInt8(0, 20); buf.writeUInt8(1, 21); buf.writeUInt8(2, 22);
  buf.writeUInt8(0, 30); buf.writeUInt8(0, 31);
  buf.writeInt32LE(1, 56); buf.writeInt32LE(1, 60); buf.writeInt32LE(5, 64); buf.writeInt32LE(1, 68); buf.writeInt32LE(1, 72);
  return buf;
}
function buildDisplayDeviceW({ name = '', description = '', flags = 0, id = '', key = '' } = {}) {
  const buf = Buffer.alloc(840);
  buf.writeUInt32LE(840, 0);
  wide(buf, name, 4, 32); wide(buf, description, 68, 128);
  buf.writeUInt32LE(flags >>> 0, 324);
  wide(buf, id, 328, 128); wide(buf, key, 584, 128);
  return buf;
}
function displayEntries(ctx) {
  const raw = str(ctx, 'fact.d11', '1920x1080:60:100:e');
  const parsed = raw.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
  const displays = parsed.length ? parsed : ['1920x1080:60:100:e'];
  const gpuId = (Array.isArray(fixed(ctx, 'fact.d8')) ? fixed(ctx, 'fact.d8') : String(fixed(ctx, 'fact.d8') || '10de:2684')).toString();
  const [ven, dev] = String(gpuId).split(/[,:]/).map((x) => x.trim()).filter(Boolean);
  const vendor = /^10de$/i.test(ven || '') ? 'NVIDIA' : (/^(1002|1022)$/i.test(ven || '') ? 'AMD' : (/^8086$/i.test(ven || '') ? 'Intel' : 'Generic'));
  const venHex = (ven || '10de').toUpperCase().padStart(4, '0');
  const devHex = (dev || '2684').toUpperCase().padStart(4, '0');
  return displays.map((entry, idx) => {
    const [res, hz, scale] = entry.split(':');
    return {
      name: `\\\\.\\DISPLAY${idx + 1}`,
      description: `${vendor} ${idx === 0 ? 'Graphics Adapter' : 'Display Adapter'}`,
      flags: idx === 0 ? 5 : 1,
      id: `PCI\\VEN_${venHex}&DEV_${devHex}&SUBSYS_00000000&REV_01`,
      key: `\\Registry\\Machine\\System\\CurrentControlSet\\Control\\Video\\{00000000-0000-0000-0000-000000000000}\\000${idx}`,
      res, hz, scale,
    };
  });
}

// ---------------------------------------------------------- registry helpers
const utf16z = (s) => Buffer.from(String(s ?? '') + '\0', 'utf16le');
const dword = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(Number(n) >>> 0, 0); return b; };
const filetimeNow = () => {
  const b = Buffer.alloc(8); const t = BigInt(Date.now() + 11644473600000) * 10000n; b.writeBigUInt64LE(t, 0); return b;
};
const fakeSid = (ctx, rid) => {
  const seed = crypto.createHash('sha256')
    .update('sid|' + String(fixed(ctx, 'inner.machineGuid') || '') + '|' + String(fixed(ctx, 'fact.d5') || ''))
    .digest('hex')
    .slice(0, 8);
  const authority = (Math.abs(Number.parseInt(seed, 16)) || 1234567890) % 9000000000 + 1000000000;
  return `S-1-5-21-${authority}-${2000000000}-${1500000000}-${rid}`;
};

function registryValues(ctx) {
  const cpu = str(ctx, 'fact.d5', 'Intel(R) Core(TM) i7-12700K');
  const driver = str(ctx, 'fact.d9', '31.0.15.3699');
  return {
    'v|SYSTEM\\Setup|CloneTag': utf16z(''),
    'v|HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0|Update Revision': Buffer.from([0x40, 0x0f, 0xb4, 0x00]),
    'v|SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\SharedPC|SharedPCMode': dword(0),
    'v|SYSTEM\\CurrentControlSet\\Control|PortableOperatingSystem': dword(0),
    'v|SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AppModelUnlock|AllowDevelopmentWithoutDevLicense': dword(0),
    'v|SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SoftwareProtectionPlatform|KeyManagementServiceName': utf16z(''),
    'v|SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon|AutoAdminLogon': utf16z('0'),
    'v|SYSTEM\\CurrentControlSet\\Services\\sshd|Start': dword(4),
    'v|SOFTWARE\\Microsoft\\WindowsSelfHost\\Applicability|BranchName': utf16z(''),
    'v|HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0|ProcessorNameString': utf16z(cpu),
    'V|SYSTEM\\CurrentControlSet\\Control\\Video\\|DriverVersion': utf16z(driver),
    'v|SOFTWARE\\Microsoft\\Windows Defender\\Signature Updates|SignaturesLastUpdated': filetimeNow(),
    'v|SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion|DigitalProductId4': deterministic(ctx, 'DigitalProductId4', 1272),
  };
}

// ------------------------------------------------------------ disk / display
function diskModelForCapacity(gb) {
  if (gb >= 4096) return 'Samsung SSD 990 PRO 4TB';
  if (gb >= 2048) return 'Samsung SSD 990 PRO 2TB';
  if (gb >= 1024) return 'Samsung SSD 990 PRO 1TB';
  if (gb >= 512) return 'Samsung SSD 870 EVO 1TB';
  return 'Samsung SSD 870 EVO 500GB';
}
function diskInfo(ctx) {
  const out = Buffer.alloc(396);
  out.writeUInt32LE(40, 0); out.writeUInt32LE(396, 4); out.writeUInt32LE(0x01000000, 8);
  const serial = crypto.createHash('sha256').update('disk|' + String(fixed(ctx, 'inner.machineGuid') || '')).digest('hex').slice(0, 8).toUpperCase();
  const model = diskModelForCapacity(num(ctx, 'fact.d59', 2048));
  const id = `E823_8FA6_BF53_0001_001B_448B_4238_${serial.slice(0, 4)}.`;
  const modelOff = 57, serialOff = 122, idOff = 139;
  out.writeUInt32LE(modelOff, 16); out.writeUInt32LE(serialOff, 20); out.writeUInt32LE(idOff, 24); out.writeUInt32LE(17, 28);
  out.write(model, modelOff, 'ascii'); out.write(serial, serialOff, 'ascii'); out.write(id, idOff, 'ascii');
  return out;
}

const listText = (items, sep = '\n') => items.join(sep);
const MODULES = [
  'ntdll.dll', 'KERNEL32.DLL', 'KERNELBASE.dll', 'KERNELAPPSEGMENT.DLL', 'USER32.dll', 'win32u.dll',
  'GDI32.dll', 'gdi32full.dll', 'msvcp_win.dll', 'ucrtbase.dll', 'ADVAPI32.dll', 'msvcrt.dll', 'sechost.dll',
  'RPCRT4.dll', 'SHELL32.dll', 'SHCORE.dll', 'SHLWAPI.dll', 'combase.dll', 'bcryptPrimitives.dll', 'OLE32.dll',
  'OLEAUT32.dll', 'CRYPT32.dll', 'CRYPTSP.dll', 'WINTRUST.dll', 'USERENV.dll', 'profapi.dll', 'IMM32.dll',
  'WS2_32.dll', 'WINHTTP.dll', 'DNSAPI.dll', 'IPHLPAPI.DLL', 'NETAPI32.dll', 'WTSAPI32.dll', 'SETUPAPI.dll',
  'CFGMGR32.dll', 'POWRPROF.dll', 'WINMM.dll', 'TBS.dll', 'SLWGA.dll', 'SLBCSP.dll', 'SLC.dll', 'oleacc.dll',
];
const PROCESSES = [
  'System', 'Registry', 'smss.exe', 'csrss.exe', 'wininit.exe', 'services.exe', 'lsass.exe', 'svchost.exe',
  'fontdrvhost.exe', 'winlogon.exe', 'dwm.exe', 'explorer.exe', 'RuntimeBroker.exe', 'SearchHost.exe',
  'ShellExperienceHost.exe', 'StartMenuExperienceHost.exe', 'TextInputHost.exe', 'ctfmon.exe', 'conhost.exe',
  'spoolsv.exe', 'taskhostw.exe', 'SecurityHealthService.exe', 'MsMpEng.exe', 'NisSrv.exe', 'audiodg.exe',
  'claude.exe', 'msedgewebview2.exe', 'SearchIndexer.exe', 'WmiPrvSE.exe', 'dllhost.exe',
];
const SYSTEM_ENV = [
  'ALLUSERSPROFILE', 'APPDATA', 'CommonProgramFiles', 'CommonProgramFiles(x86)', 'CommonProgramW6432',
  'COMPUTERNAME', 'ComSpec', 'DriverData', 'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'LOGONSERVER', 'NUMBER_OF_PROCESSORS',
  'OneDrive', 'OS', 'PATH', 'PATHEXT', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER', 'PROCESSOR_LEVEL',
  'PROCESSOR_REVISION', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'PROMPT', 'PSModulePath',
  'PUBLIC', 'SESSIONNAME', 'SystemDrive', 'SystemRoot', 'TEMP', 'TMP', 'USERDOMAIN', 'USERDOMAIN_ROAMINGPROFILE',
  'USERNAME', 'USERPROFILE', 'windir',
];
const COMMON_FONTS = ['Arial', 'Calibri', 'Cambria', 'Consolas', 'Courier New', 'Georgia', 'Segoe UI', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana', 'Microsoft YaHei', 'Malgun Gothic'];

function tokenResult(len, success, member) {
  const b = Buffer.alloc(len);
  b.writeUInt32LE(success ? 1 : 0, 0);
  if (len >= 12) b.writeUInt32LE(member ? 1 : 0, 8);
  return b;
}
function tpmPlatformType(ctx) {
  const cpu = String(str(ctx, 'fact.d5', 'AMD Ryzen 7 9800X3D')).toLowerCase();
  const vendor = cpu.includes('intel') ? 'Intel' : 'AMD';
  const firmware = vendor === 'Intel' ? '392748.0' : '393248.6';
  return utf16z(`TPM-Version:2.0 -Level:0-Revision:1.59-VendorID:'${vendor} '-Firmware:${firmware}`);
}
function tpmPublicBlob(ctx, label) {
  const b = deterministic(ctx, 'tpm:' + label, 283);
  const head = Buffer.from('52534131000800000300000000010000000000000000000000010001', 'hex');
  head.copy(b, 0);
  return b;
}

const encoders = {};

// core hardware / power
encoders['f|kernel32|GlobalMemoryStatusEx|b0|64|64'] = (ctx) => record(80, successHeader(), buildMemoryStatusEx({ memoryMB: num(ctx, 'fact.d7', 32768) }));
encoders['f|kernel32|GetPhysicallyInstalledSystemMemory|b0|8|'] = (ctx) => { const b = Buffer.alloc(24); b.writeUInt32LE(1, 0); b.writeBigUInt64LE(BigInt(num(ctx, 'fact.d7', 32768)) * 1024n, 8); return b; };
encoders['f|kernel32|GetActiveProcessorCount|65535|0|'] = (ctx) => { const b = Buffer.alloc(16); b.writeUInt32LE(num(ctx, 'fact.d6', 16), 0); return b; };
const hostUptimeMs = () => {
  try { return Math.max(0, Math.round(os.uptime() * 1000)); } catch { return 0; }
};
encoders['f|kernel32|GetTickCount64||0|'] = (ctx) => {
  const b = Buffer.alloc(16);
  const ms = fixed(ctx, 'fact.d13') !== null
    ? BigInt(num(ctx, 'fact.d13', 120)) * 60000n + 12000n
    : BigInt(hostUptimeMs());
  b.writeBigUInt64LE(ms, 0);
  return b;
};
encoders['f|kernel32|GetSystemPowerStatus|b0|12|'] = () => record(24, successHeader(), buildPowerStatus());
encoders['f|powrprof|GetPwrCapabilities|b0|128|'] = () => { const b = Buffer.alloc(144); successHeader().copy(b, 0); buildPowerCapabilities().copy(b, 8); return b; };
encoders['f|powrprof|PowerDeterminePlatformRoleEx|2|0|'] = () => { const b = Buffer.alloc(16); b.writeUInt32LE(1, 0); return b; };
encoders['f|kernel32|IsProcessorFeaturePresent|21|0|'] = () => { const b = Buffer.alloc(16); b.writeUInt32LE(1, 0); return b; };
encoders['f|kernel32|GetFirmwareType|b0|4|'] = () => { const b = Buffer.alloc(16); b.writeUInt32LE(2, 8); return b; };
encoders['h|kernel32|IsWow64Process2|g,b0,b4|8'] = () => { const b = Buffer.alloc(24); b.writeUInt32LE(1, 0); b.writeUInt32LE(0, 8); b.writeUInt32LE(0x8664, 12); return b; };
encoders['f|user32|GetSystemMetrics|8193|0|'] = () => Buffer.alloc(16);
encoders['f|user32|GetSystemMetrics|4096|0|'] = () => Buffer.alloc(16);
encoders['f|winmm|waveOutGetNumDevs||0|'] = () => { const b = Buffer.alloc(16); b.writeUInt32LE(2, 0); return b; };

// display devices
for (let i = 0; i < 10; i += 1) {
  encoders[`f|user32|EnumDisplayDevicesW|0,${i},b0,0|840|840`] = (ctx) => {
    const b = Buffer.alloc(856);
    const entries = displayEntries(ctx);
    const active = i < entries.length;
    b.writeUInt32LE(active ? 1 : 0, 0);
    b.writeUInt32LE(840, 8);
    if (active) buildDisplayDeviceW(entries[i]).copy(b, 8);
    else buildDisplayDeviceW({}).copy(b, 8);
    return b;
  };
}

// CPU / c-command probes
function cpuChunks(ctx) {
  const cpu = String(str(ctx, 'fact.d5', 'Intel(R) Core(TM) i7-12700K'));
  const out = Buffer.alloc(48, 0x20);
  const text = cpu.slice(0, 47);
  out.write(text, 0, 'ascii');
  out[47] = 0;
  return [out.subarray(0, 16), out.subarray(16, 32), out.subarray(32, 48)];
}
encoders['c|2147483650'] = (ctx) => Buffer.from(cpuChunks(ctx)[0]);
encoders['c|2147483651'] = (ctx) => Buffer.from(cpuChunks(ctx)[1]);
encoders['c|2147483652'] = (ctx) => Buffer.from(cpuChunks(ctx)[2]);
encoders['c|1'] = (ctx) => deterministic(ctx, 'c1', 16);
encoders['c|1073741824'] = () => Buffer.alloc(16);
encoders['c|1073741825'] = () => Buffer.alloc(16);
encoders['c|1073741827'] = () => Buffer.alloc(16);

// registry / disk / ids
for (const [q, fn] of Object.entries(registryValues({}))) encoders[q] = fn;
encoders['d|2954240'] = (ctx) => diskInfo(ctx);
encoders['w|Windows.System.Profile.SystemIdentification'] = (ctx) => { const b = Buffer.alloc(33); b[0] = 1; deterministic(ctx, 'sysid', 32).copy(b, 1); return b; };
encoders['v|SYSTEM\\Setup|CloneTag'] = () => utf16z('');
encoders['v|HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0|Update Revision'] = () => Buffer.from([0x40, 0x0f, 0xb4, 0x00]);
encoders['v|SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\SharedPC|SharedPCMode'] = () => dword(0);
encoders['v|SYSTEM\\CurrentControlSet\\Control|PortableOperatingSystem'] = () => dword(0);
encoders['v|SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AppModelUnlock|AllowDevelopmentWithoutDevLicense'] = () => dword(0);
encoders['v|SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SoftwareProtectionPlatform|KeyManagementServiceName'] = () => utf16z('');
encoders['v|SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon|AutoAdminLogon'] = () => utf16z('0');
encoders['v|SYSTEM\\CurrentControlSet\\Services\\sshd|Start'] = () => dword(4);
encoders['v|SOFTWARE\\Microsoft\\WindowsSelfHost\\Applicability|BranchName'] = () => utf16z('');
encoders['v|HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0|ProcessorNameString'] = (ctx) => utf16z(str(ctx, 'fact.d5', 'Intel(R) Core(TM) i7-12700K'));
encoders['V|SYSTEM\\CurrentControlSet\\Control\\Video\\|DriverVersion'] = (ctx) => utf16z(str(ctx, 'fact.d9', '31.0.15.3699'));
encoders['v|SOFTWARE\\Microsoft\\Windows Defender\\Signature Updates|SignaturesLastUpdated'] = () => filetimeNow();
encoders['v|SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion|DigitalProductId4'] = (ctx) => deterministic(ctx, 'DigitalProductId4', 1272);

// registry key existence / enumeration
encoders['k|SYSTEM\\HardwareConfig'] = (ctx) => { const guid = str(ctx, 'inner.hwProfileGuid', '{95897853-6a6c-9814-a01b-345a60cc7e46}'); return Buffer.from(guid + '\nCurrent', 'utf8'); };
encoders['k|SYSTEM\\Setup'] = () => Buffer.from('AllowStart\nBuildUpdate\nDJOIN\nPid\nService Reporting API\nSetupCl\nStatus\nTimers\nSetupapiLogStatus', 'utf8');
encoders['k|SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList'] = (ctx) => Buffer.from(['S-1-5-18', 'S-1-5-19', 'S-1-5-20', fakeSid(ctx, 1001), fakeSid(ctx, 1002), fakeSid(ctx, 500)].join('\n'), 'utf8');
for (const q of [
  'k|SYSTEM\\CurrentControlSet\\Control\\CloudDomainJoin\\TenantInfo', 'k|SYSTEM\\CurrentControlSet\\Enum\\BTH',
  'k|SYSTEM\\CurrentControlSet\\Services\\frxsvc', 'k|SYSTEM\\CurrentControlSet\\Services\\BrokerAgent',
  'k|SYSTEM\\CurrentControlSet\\Services\\ctxProfile', 'k|SYSTEM\\CurrentControlSet\\Services\\WSNM',
  'k|SYSTEM\\CurrentControlSet\\Services\\svservice',
]) encoders[q] = () => null;

// security / tokens / TPM
encoders['f|mdmregistration|IsDeviceRegisteredWithManagement|b0,0,0|4|'] = () => Buffer.alloc(16);
encoders['f|wscapi|WscGetSecurityProviderHealth|4,b0|4|'] = () => Buffer.alloc(16);
encoders['f|wscapi|WscGetSecurityProviderHealth|1,b0|4|'] = () => Buffer.alloc(16);
for (const q of Object.keys(encoders).filter((k) => k.startsWith('f|advapi32|CheckTokenMembership'))) encoders[q] = () => tokenResult(144, true, false);
encoders['f|advapi32|GetTokenInformation|-4,20,b0,4,b8|16|'] = () => tokenResult(32, true, false);
for (const q of [
  'x0000000000000000010100000000000502000000', 'x0000000000000000010100000000000503000000',
  'x0000000000000000010100000000000504000000', 'x0000000000000000010100000000000506000000',
  'x000000000000000001010000000000050e000000', 'x0000000000000000010100000000000571000000',
  'x0000000000000000010100000000000201000000', 'x000000000000000001020000000000054000000020000000',
  'x000000000000000001020000000000054000000024000000',
]) encoders['f|advapi32|CheckTokenMembership|0,b8,b0|128|' + q] = () => tokenResult(144, true, false);
encoders['f|slc|SLGetWindowsInformationDWORD|b8,b0|128|x0000000000000000530065006300750072006900740079002d005300500050002d00410063007400690076006100740069006f006e005200650073006500740043006f0075006e007400'] = () => Buffer.alloc(144);
encoders['f|slwga|SLIsGenuineLocal|b8,b0,0|128|x00000000000000003427c95582d6714d983ed6ec3f16059f'] = () => Buffer.alloc(144);
encoders['p|PCP_PLATFORM_TYPE'] = (ctx) => tpmPlatformType(ctx);
encoders['p|PCP_EKPUB'] = (ctx) => tpmPublicBlob(ctx, 'EK');
encoders['p|PCP_SRKPUB'] = (ctx) => tpmPublicBlob(ctx, 'SRK');
encoders['f|tbs|Tbsi_GetDeviceInfo|16,b0|16|'] = () => { const b = Buffer.alloc(32); b.writeUInt32LE(1, 0); b.writeUInt32LE(2, 8); b.writeUInt32LE(0, 12); return b; };

// network / session basics
encoders['g|netapi32|NetGetJoinInformation|0,b0,b8|NetApiBufferFree|0|0'] = () => Buffer.alloc(32);
encoders['g|netapi32|NetGetAadJoinInformation|0,b0|NetFreeAadJoinInformation|4|0'] = () => { const b = Buffer.alloc(32); b.writeUInt32LE(1, 0); return b; };
encoders['g|wtsapi32|WTSQuerySessionInformationW|0,4294967295,16,b0,b8|WTSFreeMemory|2|0'] = () => { const b = Buffer.alloc(34); b.writeUInt32LE(1, 0); b.writeUInt32LE(2, 16); return b; };
encoders['g|wtsapi32|WTSQuerySessionInformationW|0,4294967295,25,b0,b8|WTSFreeMemory|20|0'] = () => { const b = Buffer.alloc(52); b.writeUInt32LE(1, 0); b.writeUInt32LE(1, 32); b.writeUInt32LE(1, 40); b.writeUInt32LE(1, 48); return b; };
encoders['a|'] = () => Buffer.from('19320486', 'ascii');
encoders['n'] = () => Buffer.from('claude.exe', 'ascii');
encoders['y'] = () => Buffer.alloc(4);
encoders['o'] = () => Buffer.alloc(1);
encoders['r'] = () => dword(12);
encoders['s'] = (ctx) => deterministic(ctx, 's', 4);
encoders['b'] = () => Buffer.from('00f0efcde8000000', 'hex');
encoders['j'] = () => Buffer.from('40872e6b00000000', 'hex');
encoders['m'] = () => { const b = Buffer.alloc(32); [5, 10, 0x6321, 0x2721, 10, 0xa0000005, 0x90, 0x60].forEach((v, i) => b.writeUInt32LE(v >>> 0, i * 4)); return b; };
encoders['u'] = () => Buffer.from('0105000000000005150000004e056cc3c299e5ffc62cf8dcf4010000', 'hex');
encoders['i'] = (ctx) => deterministic(ctx, 'i-query', 180);

// text lists
encoders['M'] = () => { const b = Buffer.alloc(1187); Buffer.from(listText(MODULES), 'ascii').copy(b, 0); return b; };
encoders['P'] = () => { const b = Buffer.alloc(2249); Buffer.from(listText(PROCESSES), 'ascii').copy(b, 0); return b; };
encoders['E|XDG_SESSION_ID,XDG_SESSION_TYPE,XDG_CURRENT_DESKTOP,USER,USERNAME,LANG,LC_ALL,LC_TIME,LC_MESSAGES'] = () => { const b = Buffer.alloc(927); Buffer.from(listText([...SYSTEM_ENV, 'USERNAME', 'USERDOMAIN', 'LANG', 'LC_ALL', 'LC_TIME', 'LC_MESSAGES'].sort().map((n) => n + '='), '\n') + '\n', 'ascii').copy(b, 0); return b; };
encoders['l|SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts'] = () => { const b = Buffer.alloc(10649); let off = 0; for (const f of COMMON_FONTS) { const s = f + ' (TrueType)\0'; off += b.write(s, off, 'utf8'); if (off > b.length - 64) break; } return b; };
encoders['t|cfgmgr32|CM_Get_Device_Interface_ListW|x541e6372a478d011bcf700aa00b7b32a|2703424|2703428|0'] = () => null;

// ---------------------------------------------- NtQuery / package / firmware
encoders['f|ntdll|NtQuerySystemInformation|103,b0,8,0|8|8'] = () => { const b = Buffer.alloc(24); b.writeUInt32LE(8, 8); b.writeUInt32LE(500, 12); return b; };
encoders['f|ntdll|NtQuerySystemInformation|165,b0,16,0|16|16'] = (ctx) => { const b = Buffer.alloc(32); b.writeUInt32LE(num(ctx, 'fact.d6', 16) * 0x100 + 0x37, 8); return b; };
encoders['f|ntdll|NtQuerySystemInformation|196,b0,4,0|4|4'] = () => { const b = Buffer.alloc(16); b.writeUInt32LE(0x2020, 8); return b; };
encoders['f|ntdll|NtQuerySystemInformation|201,b0,8,0|8|8'] = (ctx) => { const b = Buffer.alloc(24); deterministic(ctx, 'nt-201', 8).copy(b, 8); return b; };
encoders['f|ntdll|NtQuerySystemInformation|3,b0,48,0|48|48'] = (ctx) => { const b = Buffer.alloc(64); deterministic(ctx, 'nt-3', 48).copy(b, 8); return b; };
encoders['f|ntdll|NtQuerySystemInformation|35,b0,2,0|2|2'] = () => { const b = Buffer.alloc(16); b.writeUInt16LE(0x100, 8); return b; };
encoders['f|kernel32|GetCurrentPackageFamilyName|b0,b8|300|128'] = () => { const b = Buffer.alloc(312); b.writeUInt32LE(15700, 0); return b; };
encoders['A|basic|ntdll|NtQueryInformationProcess|g,60,b0,65536,0'] = () => Buffer.alloc(0);

function encodeStringSet(strings) {
  if (!strings.length) return Buffer.from([0, 0]);
  return Buffer.concat([...strings.map((s) => Buffer.from(String(s) + '\0', 'latin1')), Buffer.from([0])]);
}
function minimalSmbiosTable(ctx) {
  const manufacturer = str(ctx, 'fact.d46', 'GenericVendor');
  const product = str(ctx, 'fact.d45', 'Generic Desktop');
  const serial = 'SYS-' + crypto.createHash('sha256').update('smbios|' + manufacturer + '|' + product + '|' + String(fixed(ctx, 'inner.machineGuid') || '')).digest('hex').slice(0, 10).toUpperCase();
  const biosVendor = /ASUSTeK|Gigabyte|Micro-Star|ASRock/i.test(manufacturer) ? 'American Megatrends Inc.' : 'GenericVendor';
  const bios = Buffer.alloc(0x18);
  bios.writeUInt8(0x00, 0); bios.writeUInt8(0x18, 1); bios.writeUInt16LE(0, 2);
  bios.writeUInt8(1, 4); bios.writeUInt8(2, 5); bios.writeUInt16LE(0xe000, 6); bios.writeUInt8(3, 8);
  bios.writeUInt8(0x0f, 9); bios.writeBigUInt64LE(1n << 3n, 0x0a); bios[0x14] = 1; bios[0x16] = 0xff; bios[0x17] = 0xff;
  const biosStrings = encodeStringSet([biosVendor, 'Generic BIOS 1.0', '01/01/2025']);
  const system = Buffer.alloc(0x1b);
  system.writeUInt8(0x01, 0); system.writeUInt8(0x1b, 1); system.writeUInt16LE(1, 2);
  system.writeUInt8(1, 4); system.writeUInt8(2, 5); system.writeUInt8(3, 6); system.writeUInt8(4, 7);
  deterministic(ctx, 'smbios-uuid', 16).copy(system, 8); system.writeUInt8(0x06, 0x18);
  const systemStrings = encodeStringSet([manufacturer, product, '1.0', serial]);
  return Buffer.concat([bios, biosStrings, system, systemStrings]);
}
encoders['f|kernel32|GetSystemFirmwareTable|1381190978,0,b0,65536|65536|'] = (ctx) => {
  const table = minimalSmbiosTable(ctx);
  const raw = Buffer.alloc(8);
  raw.writeUInt8(0, 0); raw.writeUInt8(3, 1); raw.writeUInt8(8, 2); raw.writeUInt8(0, 3); raw.writeUInt32LE(table.length, 4);
  const out = Buffer.alloc(65552);
  out.writeUInt32LE(8 + raw.length + table.length, 0);
  raw.copy(out, 8); table.copy(out, 16);
  return out;
};
const ACPI_SIGS = ['MCFG', 'FACP', 'APIC', 'IVRS', 'HPET', 'FPDT', '_SDM', 'SSDT', 'SSDT', 'FIDT', 'UEFI', 'VFCT', 'SSDT', 'SSDT', 'BGRT', 'TPM2', 'SSDT', 'SSDT'];
encoders['f|kernel32|EnumSystemFirmwareTables|1094930505,b0,1024|1024|'] = () => {
  const b = Buffer.alloc(1040); const bytes = Buffer.from(ACPI_SIGS.join(''), 'ascii'); b.writeUInt32LE(bytes.length, 0); bytes.copy(b, 8); return b;
};
encoders['f|kernel32|GetSystemFirmwareTable|1094930505,1346584902,b0,1024|1024|'] = () => {
  const b = Buffer.alloc(1040); b.writeUInt32LE(276, 0);
  const t = 8; b.write('FACP', t, 'ascii'); b.writeUInt32LE(276, t + 4); b.writeUInt8(6, t + 8); b.write('GENERIC', t + 10, 'ascii'); b.write('GENERIC ', t + 16, 'ascii');
  b.writeUInt32LE(1, t + 24); b.write('GNSX', t + 28, 'ascii'); b.writeUInt32LE(1, t + 32);
  let sum = 0; for (let i = t; i < t + 276; i += 1) sum += b[i]; b[t + 9] = ((0 - sum) & 0xff);
  return b;
};

// ------------------------------------------------ network table approximations
encoders['f|iphlpapi|GetIpAddrTable|b8,b0,0|2056|2048'] = () => {
  const b = Buffer.alloc(2072); b.writeUInt32LE(2048, 8); b.writeUInt32LE(2, 16);
  const rows = [
    { addr: [192, 168, 1, 57], index: 12, mask: [255, 255, 255, 0], bc: [192, 168, 1, 255], reasm: 65535 },
    { addr: [127, 0, 0, 1], index: 1, mask: [255, 0, 0, 0], bc: [0, 0, 0, 0], reasm: 65535 },
  ];
  rows.forEach((r, i) => {
    const o = 20 + i * 24;
    b[o] = r.addr[0]; b[o + 1] = r.addr[1]; b[o + 2] = r.addr[2]; b[o + 3] = r.addr[3];
    b.writeUInt32LE(r.index, o + 4);
    b[o + 8] = r.mask[0]; b[o + 9] = r.mask[1]; b[o + 10] = r.mask[2]; b[o + 11] = r.mask[3];
    b[o + 12] = r.bc[0]; b[o + 13] = r.bc[1]; b[o + 14] = r.bc[2]; b[o + 15] = r.bc[3];
    b.writeUInt32LE(r.reasm, o + 16); b.writeUInt32LE(1, o + 20);
  });
  return b;
};
encoders['f|iphlpapi|GetNetworkParams|b8,b0|2056|2048'] = (ctx) => {
  const b = Buffer.alloc(2072); b.writeUInt32LE(2048, 8);
  const host = 'DESKTOP-' + crypto.createHash('sha256').update('host|' + String(fixed(ctx, 'given.a') || '')).digest('hex').slice(0, 7).toUpperCase();
  b.write(host.slice(0, 131), 16, 'ascii');
  b.write('workgroup', 148, 'ascii');
  return b;
};
encoders['f|iphlpapi|GetExtendedTcpTable|b8,b0,0,2,0,0|16392|16384'] = () => {
  const b = Buffer.alloc(16408); const rows = [[2, 0, 0, 135], [2, 0, 0, 445], [2, 0, 0, 5353], [2, 127, 0, 1, 5000]];
  b.writeUInt32LE(2048, 8); b.writeUInt32LE(rows.length, 16);
  rows.forEach((r, i) => {
    const o = 20 + i * 24; b.writeUInt32LE(2, o); b.writeUInt32LE(0, o + 4);
    b.writeUInt16LE(0, o + 8); b.writeUInt16BE(r[3], o + 8); b.writeUInt32LE(0, o + 12); b.writeUInt16LE(0, o + 16); b.writeUInt32LE(2, o + 20);
  });
  return b;
};
encoders['g|iphlpapi|GetIfTable2|b0|FreeMibTable|8|1352'] = (ctx) => {
  const b = Buffer.alloc(81160); b.writeUInt32LE(1, 32);
  const row = 36; b.writeUInt32LE(6, row + 0); b.writeUInt32LE(6, row + 4); // Type/IfType
  // Generic adapter alias/description in the wide fields is layout-sensitive; keep zeroed metadata but one valid entry.
  b.writeUInt32LE(1500, row + 576); b.writeUInt32LE(1, row + 580);
  deterministic(ctx, 'ifrow', 6).copy(b, row + 584);
  return b;
};
encoders['f|kernel32|GetLogicalProcessorInformationEx|0,b8,b0|65536|65528'] = (ctx) => {
  const b = Buffer.alloc(65552); const cores = Math.max(4, Math.min(32, num(ctx, 'fact.d6', 16)));
  b.writeUInt32LE(1, 0); const recLen = 48; b.writeUInt32LE(recLen + 8 * cores, 8);
  for (let i = 0; i < Math.min(cores, 32); i += 1) {
    const o = 16 + i * recLen; b.writeUInt32LE(0, o); b.writeUInt32LE(recLen, o + 4); b.writeUInt32LE(1, o + 8);
    b.writeUInt32LE(i, o + 32);
  }
  return b;
};

// Queries whose natural response changes between calls (currently time-based).
const dynamicQueries = new Set([
  'v|SOFTWARE\\Microsoft\\Windows Defender\\Signature Updates|SignaturesLastUpdated',
]);

module.exports = { encoders, dynamicQueries };
