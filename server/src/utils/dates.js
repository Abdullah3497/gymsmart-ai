const PAKISTAN_OFFSET_MS = 5 * 60 * 60 * 1000;

export function gymDateKey(value = new Date()) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split('-').map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (
      parsed.getUTCFullYear() !== year ||
      parsed.getUTCMonth() !== month - 1 ||
      parsed.getUTCDate() !== day
    ) {
      throw new RangeError('Invalid gym calendar date');
    }
    return value;
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new RangeError('Invalid gym calendar date');
  const pakistanDate = new Date(date.getTime() + PAKISTAN_OFFSET_MS);
  const year = pakistanDate.getUTCFullYear();
  const month = String(pakistanDate.getUTCMonth() + 1).padStart(2, '0');
  const day = String(pakistanDate.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function startOfGymDay(value = new Date()) {
  const [year, month, day] = gymDateKey(value).split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day) - PAKISTAN_OFFSET_MS);
}

export function endOfGymDay(value = new Date()) {
  return new Date(startOfGymDay(value).getTime() + 24 * 60 * 60 * 1000 - 1);
}

export function addGymDays(value, days) {
  if (!Number.isInteger(days)) throw new RangeError('Gym calendar day offset must be an integer');
  const [year, month, day] = gymDateKey(value).split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return startOfGymDay(
    `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(
      shifted.getUTCDate()
    ).padStart(2, '0')}`
  );
}

function gymMonthParts(value = new Date()) {
  const [year, month] = gymDateKey(value).split('-').map(Number);
  return { year, month };
}

export function startOfDay(date = new Date()) {
  return startOfGymDay(date);
}

export function endOfDay(date = new Date()) {
  return endOfGymDay(date);
}

export function addDays(date, days) {
  return addGymDays(date, Math.trunc(days));
}

export function dateKey(date = new Date()) {
  return gymDateKey(date);
}

export function startOfMonth(date = new Date()) {
  const { year, month } = gymMonthParts(date);
  return new Date(Date.UTC(year, month - 1, 1) - PAKISTAN_OFFSET_MS);
}

export function endOfMonth(date = new Date()) {
  const { year, month } = gymMonthParts(date);
  return new Date(Date.UTC(year, month, 1) - PAKISTAN_OFFSET_MS - 1);
}

export function startOfPrevMonth(date = new Date()) {
  const { year, month } = gymMonthParts(date);
  const prev = new Date(Date.UTC(year, month - 2, 1));
  return new Date(prev.getTime() - PAKISTAN_OFFSET_MS);
}

export function endOfPrevMonth(date = new Date()) {
  return new Date(startOfMonth(date).getTime() - 1);
}

const TIME_OF_DAY = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Minutes after midnight for an "HH:MM" string (24-hour); throws on anything else. */
export function parseTimeOfDay(value) {
  const match = TIME_OF_DAY.exec(String(value ?? ''));
  if (!match) throw new RangeError('Time must be HH:MM (24-hour)');
  return Number(match[1]) * 60 + Number(match[2]);
}

/** The instant of a Pakistan wall-clock date and time, e.g. ("2026-12-22", "18:30"). */
export function gymDateTime(dateValue, timeValue) {
  return new Date(startOfGymDay(dateValue).getTime() + parseTimeOfDay(timeValue) * 60 * 1000);
}

/** Minutes after Pakistan midnight for an instant. */
export function gymMinutesOfDay(value = new Date()) {
  const date = new Date(value);
  return Math.floor((date.getTime() - startOfGymDay(date).getTime()) / 60000);
}

/** Day of the week (0 = Sunday … 6 = Saturday) of an instant's Pakistan date. */
export function gymWeekday(value = new Date()) {
  const [year, month, day] = gymDateKey(value).split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}
