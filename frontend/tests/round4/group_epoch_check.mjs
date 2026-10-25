import assert from "node:assert/strict";

import { chooseRotationEpoch } from "../../src/api/groupEpoch.ts";

// Existing owner envelope for the current epoch => rotate to current + 1.
assert.equal(chooseRotationEpoch(1, true), 2);
assert.equal(chooseRotationEpoch(7, true), 8);

// No owner envelope => the group still needs its initial current-epoch key.
assert.equal(chooseRotationEpoch(1, false), 1);
assert.equal(chooseRotationEpoch(7, false), 7);

console.log("ROTATION EPOCH CHECK OK");
