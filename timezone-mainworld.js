function privacyGuardTimezoneMainWorld(zone) {
  'use strict';
  const KEY = typeof Symbol === 'function' ? Symbol.for('privacy-guard.timezone.v1') : '__privacy_guard_timezone_v1__';
  const root = typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : self);
  const existing = root[KEY];
  if (existing && typeof existing.setZone === 'function') {
    existing.setZone(zone);
    return;
  }
  try {
    const NativeDate = Date;
    const NativeDateTimeFormat = Intl && Intl.DateTimeFormat;
    if (typeof NativeDate !== 'function' || typeof NativeDateTimeFormat !== 'function') return;
    const dateProto = NativeDate.prototype;
    const nativeGetTime = dateProto.getTime;
    const nativeGetTimezoneOffset = dateProto.getTimezoneOffset;
    const nativeToString = dateProto.toString;
    const nativeToTimeString = dateProto.toTimeString;
    const nativeToDateString = dateProto.toDateString;
    const nativeToLocaleString = dateProto.toLocaleString;
    const nativeToLocaleDateString = dateProto.toLocaleDateString;
    const nativeToLocaleTimeString = dateProto.toLocaleTimeString;
    const nativeDateParse = NativeDate.parse;
    const nativeGetFullYear = dateProto.getFullYear;
    const nativeGetMonth = dateProto.getMonth;
    const nativeGetDate = dateProto.getDate;
    const nativeGetDay = dateProto.getDay;
    const nativeGetHours = dateProto.getHours;
    const nativeGetMinutes = dateProto.getMinutes;
    const nativeGetSeconds = dateProto.getSeconds;
    const nativeSetTime = dateProto.setTime;
    const nativeSetHours = dateProto.setHours;
    const nativeSetMinutes = dateProto.setMinutes;
    const nativeSetSeconds = dateProto.setSeconds;
    const nativeSetMilliseconds = dateProto.setMilliseconds;
    const nativeSetDate = dateProto.setDate;
    const nativeSetMonth = dateProto.setMonth;
    const nativeSetFullYear = dateProto.setFullYear;

    const state = { zone: null };

    function validateZone(value) {
      if (typeof value !== 'string' || !value) return null;
      try {
        new NativeDateTimeFormat('en-US', { timeZone: value }).format(0);
        return value;
      } catch (e) {
        return null;
      }
    }

    function partsFor(ts, z, monthStyle) {
      const options = {
        timeZone: z, hourCycle: 'h23', year: 'numeric', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        weekday: 'short', timeZoneName: 'long',
      };
      options.month = monthStyle || '2-digit';
      const fmt = new NativeDateTimeFormat('en-US', options);
      const list = fmt.formatToParts(new NativeDate(ts));
      const out = {};
      for (let i = 0; i < list.length; i++) out[list[i].type] = list[i].value;
      return out;
    }

    function offsetMinutes(ts, z) {
      if (typeof ts !== 'number' || !isFinite(ts)) return NaN;
      try {
        const p = partsFor(ts, z, '2-digit');
        let hour = Number(p.hour);
        if (hour === 24) hour = 0;
        const utcMs = NativeDate.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), hour, Number(p.minute), Number(p.second));
        const floored = Math.floor(ts / 1000) * 1000;
        // Same sign as Date.prototype.getTimezoneOffset(): UTC minus local.
        return Math.round((floored - utcMs) / 60000);
      } catch (e) {
        return NaN;
      }
    }

    function shifted(ts, z) {
      const off = offsetMinutes(ts, z);
      if (!isFinite(off)) return null;
      return new NativeDate(ts - off * 60000);
    }

    function wallToUtc(utcGuess, z) {
      if (typeof utcGuess !== 'number' || !isFinite(utcGuess)) return NaN;
      const off = offsetMinutes(utcGuess, z);
      if (!isFinite(off)) return utcGuess;
      let ts = utcGuess + off * 60000;
      const off2 = offsetMinutes(ts, z);
      if (isFinite(off2) && off2 !== off) ts = utcGuess + off2 * 60000;
      return ts;
    }

    function offsetText(ts, z) {
      const off = offsetMinutes(ts, z);
      if (!isFinite(off)) return 'GMT';
      const sign = off <= 0 ? '+' : '-';
      const abs = Math.abs(off);
      const hh = Math.floor(abs / 60);
      const mm = abs % 60;
      return 'GMT' + sign + (hh < 10 ? '0' : '') + hh + (mm < 10 ? '0' : '') + mm;
    }

    function invalidDate(d) {
      return !isFinite(nativeGetTime.call(d));
    }

    function fakeToString(d, z) {
      if (invalidDate(d)) return 'Invalid Date';
      const ts = nativeGetTime.call(d);
      const p = partsFor(ts, z, 'short');
      return p.weekday + ' ' + p.month + ' ' + p.day + ' ' + p.year + ' '
        + p.hour + ':' + p.minute + ':' + p.second + ' ' + offsetText(ts, z)
        + ' (' + (p.timeZoneName || z) + ')';
    }

    function fakeToTimeString(d, z) {
      if (invalidDate(d)) return 'Invalid Date';
      const ts = nativeGetTime.call(d);
      const p = partsFor(ts, z, 'short');
      return p.hour + ':' + p.minute + ':' + p.second + ' ' + offsetText(ts, z)
        + ' (' + (p.timeZoneName || z) + ')';
    }

    function fakeToDateString(d, z) {
      if (invalidDate(d)) return 'Invalid Date';
      const p = partsFor(nativeGetTime.call(d), z, 'short');
      return p.weekday + ' ' + p.month + ' ' + p.day + ' ' + p.year;
    }

    function localGetter(nativeLocal, utcName) {
      return function () {
        const z = state.zone;
        if (!z) return nativeLocal.apply(this, arguments);
        if (invalidDate(this)) return NaN;
        const s = shifted(nativeGetTime.call(this), z);
        if (!s) return NaN;
        return s[utcName]();
      };
    }

    function wrapLocale(nativeFn) {
      return function (locales, options) {
        const z = state.zone;
        if (!z) return nativeFn.call(this, locales, options);
        let opts = options;
        if (opts === undefined) opts = { timeZone: z };
        else if (opts && typeof opts === 'object' && opts.timeZone === undefined) {
          opts = Object.assign({}, opts, { timeZone: z });
        }
        return nativeFn.call(this, locales, opts);
      };
    }

    function setLocal(d, z, y, mo, da, h, mi, se, ms) {
      if (invalidDate(d)) return NaN;
      const guess = NativeDate.UTC(y, mo, da, h, mi, se, ms);
      const ts = wallToUtc(guess, z);
      nativeSetTime.call(d, ts);
      return ts;
    }

    dateProto.getTimezoneOffset = function () {
      const z = state.zone;
      if (!z) return nativeGetTimezoneOffset.call(this);
      if (invalidDate(this)) return NaN;
      return offsetMinutes(nativeGetTime.call(this), z);
    };
    dateProto.getFullYear = localGetter(nativeGetFullYear, 'getUTCFullYear');
    dateProto.getMonth = localGetter(nativeGetMonth, 'getUTCMonth');
    dateProto.getDate = localGetter(nativeGetDate, 'getUTCDate');
    dateProto.getDay = localGetter(nativeGetDay, 'getUTCDay');
    dateProto.getHours = localGetter(nativeGetHours, 'getUTCHours');
    dateProto.getMinutes = localGetter(nativeGetMinutes, 'getUTCMinutes');
    dateProto.getSeconds = localGetter(nativeGetSeconds, 'getUTCSeconds');

    dateProto.toString = function () {
      const z = state.zone;
      if (!z) return nativeToString.apply(this, arguments);
      return fakeToString(this, z);
    };
    dateProto.toTimeString = function () {
      const z = state.zone;
      if (!z) return nativeToTimeString.apply(this, arguments);
      return fakeToTimeString(this, z);
    };
    dateProto.toDateString = function () {
      const z = state.zone;
      if (!z) return nativeToDateString.apply(this, arguments);
      return fakeToDateString(this, z);
    };
    dateProto.toLocaleString = wrapLocale(nativeToLocaleString);
    dateProto.toLocaleDateString = wrapLocale(nativeToLocaleDateString);
    dateProto.toLocaleTimeString = wrapLocale(nativeToLocaleTimeString);

    dateProto.setHours = function (h, m, s, ms) {
      const z = state.zone;
      if (!z) return nativeSetHours.apply(this, arguments);
      if (invalidDate(this)) return NaN;
      const cur = shifted(nativeGetTime.call(this), z);
      if (!cur) return NaN;
      return setLocal(this, z, cur.getUTCFullYear(), cur.getUTCMonth(), cur.getUTCDate(),
        arguments.length > 0 ? Number(h) : NaN,
        arguments.length > 1 ? Number(m) : cur.getUTCMinutes(),
        arguments.length > 2 ? Number(s) : cur.getUTCSeconds(),
        arguments.length > 3 ? Number(ms) : cur.getUTCMilliseconds());
    };
    dateProto.setMinutes = function (m, s, ms) {
      const z = state.zone;
      if (!z) return nativeSetMinutes.apply(this, arguments);
      if (invalidDate(this)) return NaN;
      const cur = shifted(nativeGetTime.call(this), z);
      if (!cur) return NaN;
      return setLocal(this, z, cur.getUTCFullYear(), cur.getUTCMonth(), cur.getUTCDate(),
        cur.getUTCHours(), arguments.length > 0 ? Number(m) : NaN,
        arguments.length > 1 ? Number(s) : cur.getUTCSeconds(),
        arguments.length > 2 ? Number(ms) : cur.getUTCMilliseconds());
    };
    dateProto.setSeconds = function (s, ms) {
      const z = state.zone;
      if (!z) return nativeSetSeconds.apply(this, arguments);
      if (invalidDate(this)) return NaN;
      const cur = shifted(nativeGetTime.call(this), z);
      if (!cur) return NaN;
      return setLocal(this, z, cur.getUTCFullYear(), cur.getUTCMonth(), cur.getUTCDate(),
        cur.getUTCHours(), cur.getUTCMinutes(), arguments.length > 0 ? Number(s) : NaN,
        arguments.length > 1 ? Number(ms) : cur.getUTCMilliseconds());
    };
    dateProto.setMilliseconds = function (ms) {
      const z = state.zone;
      if (!z) return nativeSetMilliseconds.apply(this, arguments);
      if (invalidDate(this)) return NaN;
      const cur = shifted(nativeGetTime.call(this), z);
      if (!cur) return NaN;
      return setLocal(this, z, cur.getUTCFullYear(), cur.getUTCMonth(), cur.getUTCDate(),
        cur.getUTCHours(), cur.getUTCMinutes(), cur.getUTCSeconds(),
        arguments.length > 0 ? Number(ms) : NaN);
    };
    dateProto.setDate = function (da) {
      const z = state.zone;
      if (!z) return nativeSetDate.apply(this, arguments);
      if (invalidDate(this)) return NaN;
      const cur = shifted(nativeGetTime.call(this), z);
      if (!cur) return NaN;
      return setLocal(this, z, cur.getUTCFullYear(), cur.getUTCMonth(),
        arguments.length > 0 ? Number(da) : NaN,
        cur.getUTCHours(), cur.getUTCMinutes(), cur.getUTCSeconds(), cur.getUTCMilliseconds());
    };
    dateProto.setMonth = function (mo, da) {
      const z = state.zone;
      if (!z) return nativeSetMonth.apply(this, arguments);
      if (invalidDate(this)) return NaN;
      const cur = shifted(nativeGetTime.call(this), z);
      if (!cur) return NaN;
      return setLocal(this, z, cur.getUTCFullYear(), arguments.length > 0 ? Number(mo) : NaN,
        arguments.length > 1 ? Number(da) : cur.getUTCDate(),
        cur.getUTCHours(), cur.getUTCMinutes(), cur.getUTCSeconds(), cur.getUTCMilliseconds());
    };
    dateProto.setFullYear = function (y, mo, da) {
      const z = state.zone;
      if (!z) return nativeSetFullYear.apply(this, arguments);
      if (invalidDate(this)) return NaN;
      const cur = shifted(nativeGetTime.call(this), z);
      if (!cur) return NaN;
      return setLocal(this, z, arguments.length > 0 ? Number(y) : NaN,
        arguments.length > 1 ? Number(mo) : cur.getUTCMonth(),
        arguments.length > 2 ? Number(da) : cur.getUTCDate(),
        cur.getUTCHours(), cur.getUTCMinutes(), cur.getUTCSeconds(), cur.getUTCMilliseconds());
    };

    function wrappedParse(text) {
      const z = state.zone;
      if (z && typeof text === 'string') {
        const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(text.trim());
        if (m) {
          const ms = m[7] ? Number((m[7] + '00').slice(0, 3)) : 0;
          const guess = NativeDate.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]),
            Number(m[4]), Number(m[5]), m[6] ? Number(m[6]) : 0, ms);
          return wallToUtc(guess, z);
        }
      }
      return nativeDateParse.apply(NativeDate, arguments);
    }

    const WrappedDate = new Proxy(NativeDate, {
      construct(target, args, newTarget) {
        const z = state.zone;
        const nt = newTarget === WrappedDate ? target : newTarget;
        if (z && args.length >= 2) {
          const guess = NativeDate.UTC.apply(NativeDate, args);
          const ts = wallToUtc(guess, z);
          return Reflect.construct(target, [ts], nt);
        }
        if (z && args.length === 1 && typeof args[0] === 'string'
          && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(args[0].trim())) {
          const parsed = wrappedParse(args[0]);
          if (!isNaN(parsed)) return Reflect.construct(target, [parsed], nt);
        }
        return Reflect.construct(target, args, nt);
      },
      apply(target, thisArg, args) {
        const z = state.zone;
        if (z) return fakeToString(new NativeDate(), z);
        return Reflect.apply(target, thisArg, args);
      },
      get(target, prop, receiver) {
        if (prop === 'parse') return wrappedParse;
        return Reflect.get(target, prop, receiver);
      },
    });
    try { Object.defineProperty(dateProto, 'constructor', { value: WrappedDate, configurable: true, writable: true }); } catch (e) { /* optional */ }
    try {
      Object.defineProperty(root, 'Date', { value: WrappedDate, configurable: true, writable: true });
    } catch (e) {
      try { root.Date = WrappedDate; } catch (e2) { /* leave native Date */ }
    }

    function injectArgs(args) {
      const z = state.zone;
      if (!z) return args;
      const list = Array.prototype.slice.call(args);
      const locales = list[0];
      let options = list[1];
      if (options === undefined) options = { timeZone: z };
      else if (options && typeof options === 'object' && options.timeZone === undefined) {
        options = Object.assign({}, options, { timeZone: z });
      } else return args;
      list[1] = options;
      return list;
    }

    const WrappedDateTimeFormat = new Proxy(NativeDateTimeFormat, {
      construct(target, args, newTarget) {
        return Reflect.construct(target, injectArgs(args), newTarget === WrappedDateTimeFormat ? target : newTarget);
      },
      apply(target, thisArg, args) {
        return Reflect.construct(target, injectArgs(args), target);
      },
    });
    try {
      Object.defineProperty(Intl, 'DateTimeFormat', { value: WrappedDateTimeFormat, configurable: true, writable: true });
    } catch (e) {
      try { Intl.DateTimeFormat = WrappedDateTimeFormat; } catch (e2) { /* leave native Intl */ }
    }

    state.setZone = function (value) {
      state.zone = value === null || value === undefined || value === '' ? null : validateZone(value);
    };
    state.setZone(zone);
    try {
      Object.defineProperty(root, KEY, { value: state, configurable: true, enumerable: false, writable: false });
    } catch (e) {
      try { root[KEY] = state; } catch (e2) { /* updates still work for this call */ }
    }
  } catch (e) {
    /* never break the page */
  }
}
