const fs = require('fs');
const path = require('path');

const logFilePath = path.resolve(__dirname, '..', 'backend.log');

const originalLog = console.log;
const originalError = console.error;
const originalWarn = console.warn;

function appendToLog(prefix, args) {
  try {
    const time = new Date().toISOString();
    const str = args.map(a => {
      if (a instanceof Error) return a.stack || a.message;
      if (typeof a === 'object') {
        try { return JSON.stringify(a); } catch (_) { return String(a); }
      }
      return String(a);
    }).join(' ');
    fs.appendFileSync(logFilePath, `[${time}] [${prefix}] ${str}\n`, 'utf8');
  } catch (_) {}
}

console.log = function(...args) {
  originalLog.apply(console, args);
  appendToLog('INFO', args);
};

console.error = function(...args) {
  originalError.apply(console, args);
  appendToLog('ERROR', args);
};

console.warn = function(...args) {
  originalWarn.apply(console, args);
  appendToLog('WARN', args);
};

console.log('📡 [Logger Setup] Server log capture initialized.');

module.exports = { logFilePath };
