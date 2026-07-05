#!/usr/bin/env node
/*
 * jito-ts@4.2.1 ships generated code that does `require("./google/protobuf/timestamp")`
 * but omits that file from the published package, so importing the SDK throws
 * `Cannot find module './google/protobuf/timestamp'` at runtime.
 *
 * This patch regenerates the missing protobuf Timestamp module (matching the
 * SDK's own ts-proto output style) next to every generated file that requires
 * it. It is idempotent and safe to run on every install.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const REQUIRE_SPECIFIER = 'require("./google/protobuf/timestamp")';

const TIMESTAMP_JS = `"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.Timestamp = exports.protobufPackage = void 0;
/* eslint-disable */
const long_1 = __importDefault(require("long"));
const minimal_1 = __importDefault(require("protobufjs/minimal"));
exports.protobufPackage = "google.protobuf";
function createBaseTimestamp() {
    return { seconds: 0, nanos: 0 };
}
exports.Timestamp = {
    encode(message, writer = minimal_1.default.Writer.create()) {
        if (message.seconds !== 0) {
            writer.uint32(8).int64(message.seconds);
        }
        if (message.nanos !== 0) {
            writer.uint32(16).int32(message.nanos);
        }
        return writer;
    },
    decode(input, length) {
        const reader = input instanceof minimal_1.default.Reader ? input : new minimal_1.default.Reader(input);
        let end = length === undefined ? reader.len : reader.pos + length;
        const message = createBaseTimestamp();
        while (reader.pos < end) {
            const tag = reader.uint32();
            switch (tag >>> 3) {
                case 1:
                    message.seconds = longToNumber(reader.int64());
                    break;
                case 2:
                    message.nanos = reader.int32();
                    break;
                default:
                    reader.skipType(tag & 7);
                    break;
            }
        }
        return message;
    },
    fromJSON(object) {
        return {
            seconds: isSet(object.seconds) ? globalThis.Number(object.seconds) : 0,
            nanos: isSet(object.nanos) ? globalThis.Number(object.nanos) : 0,
        };
    },
    toJSON(message) {
        const obj = {};
        if (message.seconds !== 0) {
            obj.seconds = Math.round(message.seconds);
        }
        if (message.nanos !== 0) {
            obj.nanos = Math.round(message.nanos);
        }
        return obj;
    },
    create(base) {
        return exports.Timestamp.fromPartial(base !== null && base !== void 0 ? base : {});
    },
    fromPartial(object) {
        var _a, _b;
        const message = createBaseTimestamp();
        message.seconds = (_a = object.seconds) !== null && _a !== void 0 ? _a : 0;
        message.nanos = (_b = object.nanos) !== null && _b !== void 0 ? _b : 0;
        return message;
    },
};
function longToNumber(long) {
    if (long.gt(globalThis.Number.MAX_SAFE_INTEGER)) {
        throw new globalThis.Error("Value is larger than Number.MAX_SAFE_INTEGER");
    }
    return long.toNumber();
}
if (minimal_1.default.util.Long !== long_1.default) {
    minimal_1.default.util.Long = long_1.default;
    minimal_1.default.configure();
}
function isSet(value) {
    return value !== null && value !== undefined;
}
`;

const TIMESTAMP_DTS = `export declare const protobufPackage = "google.protobuf";
export interface Timestamp {
    seconds: number;
    nanos: number;
}
export declare const Timestamp: {
    encode(message: Timestamp, writer?: any): any;
    decode(input: any, length?: number): Timestamp;
    fromJSON(object: any): Timestamp;
    toJSON(message: Timestamp): unknown;
    create(base?: any): Timestamp;
    fromPartial(object: any): Timestamp;
};
`;

function resolveGenDir() {
  try {
    const pkgJson = require.resolve('jito-ts/package.json', {
      paths: [process.cwd()],
    });
    return path.join(path.dirname(pkgJson), 'dist', 'gen');
  } catch {
    const fallback = path.join(
      process.cwd(),
      'node_modules',
      'jito-ts',
      'dist',
      'gen',
    );
    return fs.existsSync(fallback) ? fallback : null;
  }
}

function walkJsFiles(dir, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkJsFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      out.push(full);
    }
  }
}

function main() {
  const genDir = resolveGenDir();
  if (!genDir || !fs.existsSync(genDir)) {
    // jito-ts not installed yet (or layout changed); nothing to patch.
    return;
  }

  const jsFiles = [];
  walkJsFiles(genDir, jsFiles);

  const targetDirs = new Set();
  for (const file of jsFiles) {
    let contents;
    try {
      contents = fs.readFileSync(file, 'utf-8');
    } catch {
      continue;
    }
    if (contents.includes(REQUIRE_SPECIFIER)) {
      targetDirs.add(path.join(path.dirname(file), 'google', 'protobuf'));
    }
  }

  let written = 0;
  for (const dir of targetDirs) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'timestamp.js'), TIMESTAMP_JS);
    fs.writeFileSync(path.join(dir, 'timestamp.d.ts'), TIMESTAMP_DTS);
    written++;
  }

  if (written > 0) {
    console.log(
      `[fix-jito-ts] Restored protobuf Timestamp module in ${written} location(s).`,
    );
  }
}

main();
