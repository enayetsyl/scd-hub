/**
 * The current time, behind one function so a test can set it. On main this is only the real
 * clock; dev's version of this file can also be set by the fake-2027 data generator.
 */
export function appNow(): Date {
  return new Date();
}
