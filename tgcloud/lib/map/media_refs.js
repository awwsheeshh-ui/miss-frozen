/**
 * Every storage-channel photo the bot shows, for the owner `/mapcache` warm-up.
 * Discovery ids mirror rpg/tsunade.js and rpg/jiraiya_discovery.js; a test keeps
 * them in sync.
 */
import {
  MAP_IMAGE_CHAT_ID, MAP_IMAGE_MESSAGE_ID, MAP_IMAGE_FALLBACK_MESSAGE_ID,
  LOCATION_IMAGES, VILLAGES,
} from './constants.js';
import { PETS, PET_IMAGE_CHAT_ID } from '../pet/defs.js';

export const DISCOVERY_PHOTO_IDS = Object.freeze({ tsunade: 3, jiraiya: 4 });

export function storagePhotoRefs() {
  const refs = [];
  const add = (label, chat, id) => {
    if (id == null) return;
    if (refs.some((r) => r.chat === chat && r.id === id)) return;
    refs.push({ label, chat, id });
  };
  add('main map', MAP_IMAGE_CHAT_ID, MAP_IMAGE_MESSAGE_ID);
  add('map fallback', MAP_IMAGE_CHAT_ID, MAP_IMAGE_FALLBACK_MESSAGE_ID);
  for (const [key, id] of Object.entries(LOCATION_IMAGES)) add(`location ${key}`, MAP_IMAGE_CHAT_ID, id);
  for (const v of Object.values(VILLAGES)) add(`village ${v.key}`, MAP_IMAGE_CHAT_ID, v.storageMessageId);
  add('Tsunade discovery', MAP_IMAGE_CHAT_ID, DISCOVERY_PHOTO_IDS.tsunade);
  add('Jiraiya discovery', MAP_IMAGE_CHAT_ID, DISCOVERY_PHOTO_IDS.jiraiya);
  for (const pet of Object.values(PETS)) add(`pet ${pet.id}`, PET_IMAGE_CHAT_ID, pet.imageMessageId);
  return refs;
}
