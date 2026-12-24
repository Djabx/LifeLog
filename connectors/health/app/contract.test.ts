import { contract } from '@app/test/contract';
import { healthItems } from './plan';

const weight = (day: number) => ({
  uid: `weight-${day}`,
  start: `2026-12-0${day}T07:30:00.000Z`,
  end: null,
  tz: 60,
  values: { value: 70 + day },
  note: null,
});

contract({
  id: 'health',
  fields: [{ name: 'Weight', unit: 'kg' }],
  async read(store, tileId, more) {
    const [field] = store.listFields(tileId);
    const entries = [1, 2, ...(more ? [3] : [])].map(weight);
    store.importFrom(
      'health',
      tileId,
      await healthItems(tileId, 'HKQuantityTypeIdentifierBodyMass', entries, { value: field.id }, false),
    );
  },
});
