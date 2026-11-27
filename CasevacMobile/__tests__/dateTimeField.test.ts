/**
 * Date and time of injury is one field; its text shows both parts, or
 * which part is still to pick.
 */
import { formatDateTimeLabel } from '../src/components/pickers';

test('both parts', () => {
  expect(formatDateTimeLabel('2026-11-25', '09:30')).toBe(
    '25 Nov 2026, 9:30 AM',
  );
});

test('a missing part says what is still to pick', () => {
  expect(formatDateTimeLabel('2026-11-25', null)).toBe(
    '25 Nov 2026, select time',
  );
  // Older records may hold only a time of injury.
  expect(formatDateTimeLabel(null, '14:05')).toBe('Select date, 2:05 PM');
});

test('nothing picked shows the placeholder', () => {
  expect(formatDateTimeLabel(null, null)).toBeNull();
});
