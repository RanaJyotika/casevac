/**
 * Opens Android's print screen with a report: the medic prints it or picks
 * "Save as PDF" there. JS side of android/…/report/CasevacPrintModule.
 */
import { NativeModules, Platform } from 'react-native';

interface NativePrint {
  /** Resolves once the print screen is open. */
  print(html: string, name: string): Promise<boolean>;
}

/** False when this tablet could not open its print screen. */
export async function printReport(
  html: string,
  name: string,
): Promise<boolean> {
  const native = NativeModules.CasevacPrint as NativePrint | undefined;
  if (Platform.OS !== 'android' || !native?.print) {
    return false;
  }
  try {
    return await native.print(html, name);
  } catch {
    return false;
  }
}
