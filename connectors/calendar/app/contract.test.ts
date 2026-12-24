import { contract } from '@app/test/contract';
import { calendarItems, parseIcs } from './ics';

const event = (uid: string, day: string, extra = '') =>
  `BEGIN:VEVENT\r\nUID:${uid}\r\n${extra}DTSTART:${day}T200000Z\r\nSUMMARY:Show ${day}\r\nEND:VEVENT\r\n`;
/** Two occurrences of one event share its UID, one of them still to come. */
const EVENTS = [
  event('one', '20261101'),
  event('one', '20261108', 'RECURRENCE-ID:20261107T200000Z\r\n'),
  event('two', '20990101'),
];

contract({
  id: 'calendar',
  fields: [],
  async read(store, tileId, more) {
    const events = more ? [...EVENTS, event('three', '20261120')] : EVENTS;
    const cal = parseIcs(`BEGIN:VCALENDAR\r\n${events.join('')}END:VCALENDAR\r\n`, 'UTC');
    await store.importFrom('calendar', tileId, 'Shows', await calendarItems(tileId, cal));
  },
});
