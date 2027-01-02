import { publishDue } from '../lib/pinterest/publish.js';

// Native scheduled task (tgcloud.jsonc schedule). Runs while the owner's phone
// is offline. Each pin is claimed with a lease, so overlapping runs are safe.
export default async function () {
  return publishDue();
}
