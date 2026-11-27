const { readFileSync, writeFileSync } = require('node:fs')
const { dirname, join } = require('node:path')

const root = dirname(require.resolve('@pokusew/pcsclite/package.json', {
  paths: [dirname(require.resolve('nfc-pcsc/package.json'))],
}))
const guard = '// RFID Attendance: keep native initialization and thread joins active in release builds.\n#undef NDEBUG\n'

function patch(filename, changes) {
  const path = join(root, 'src', filename)
  let source = readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
  for (const [before, after] of changes) {
    if (source.includes(after)) continue
    if (!before.test(source)) throw new Error(`Recheck the PC/SC patch for ${filename}.`)
    source = source.replace(before, () => after)
  }
  writeFileSync(path, source)
}

patch('common.h', [
  [/LPVOID lpMsgBuf;/, 'LPSTR lpMsgBuf = NULL;'],
  [/\(LPTSTR\) &lpMsgBuf/, '(LPSTR) &lpMsgBuf'],
  [/                 lpMsgBuf,/, '                 lpMsgBuf ? lpMsgBuf : "",'],
])
patch('pcsclite.h', [
  [/        PCSCLite\(\);/, '        PCSCLite();\n        std::string initializeContext();'],
])
patch('pcsclite.cpp', [
  // Windows manages its service. Let the app handle startup failures and retry asynchronously.
  [/#ifdef _WIN32\n    HKEY hKey;[\s\S]*?    \} while\(result == SCARD_E_NO_SERVICE \|\| result == SCARD_E_SERVICE_STOPPED\);/,
    '    LONG result = SCardEstablishContext(SCARD_SCOPE_SYSTEM, NULL, NULL, &m_card_context);'],
  [/    LONG result = SCardEstablishContext\(SCARD_SCOPE_SYSTEM, NULL, NULL, &m_card_context\);/,
    '}\n\nstd::string PCSCLite::initializeContext() {\n    LONG result = SCardEstablishContext(SCARD_SCOPE_SYSTEM, NULL, NULL, &m_card_context);'],
  [/        Nan::ThrowError\(error_msg\("SCardEstablishContext", result\).c_str\(\)\);/,
    '        return error_msg("SCardEstablishContext", result);'],
  [/            Nan::ThrowError\(error_msg\("SCardGetStatusChange", result\).c_str\(\)\);/,
    '            return error_msg("SCardGetStatusChange", result);'],
  [/\n    \}\n\}\n\nPCSCLite::~PCSCLite/, '\n    }\n    return {};\n}\n\nPCSCLite::~PCSCLite'],
  [/    PCSCLite\* obj = new PCSCLite\(\);\n    obj->Wrap/,
    '    PCSCLite* obj = new PCSCLite();\n    const std::string error = obj->initializeContext();\n    if (!error.empty()) {\n        delete obj;\n        Nan::ThrowError(error.c_str());\n        return;\n    }\n    obj->Wrap'],
  [/^#include "pcsclite.h"/, guard + '#include "pcsclite.h"'],
])
patch('cardreader.cpp', [[/^#include "cardreader.h"/, guard + '#include "cardreader.h"']])
