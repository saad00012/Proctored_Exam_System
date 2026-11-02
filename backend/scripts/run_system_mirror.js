const { mirrorRemainingCollections } = require('../src/services/systemMirrorService');

(async () => {
  try {
    const res = await mirrorRemainingCollections();
    console.log('Result:', JSON.stringify(res, null, 2));
    process.exit(0);
  } catch (err) {
    console.error('Fatal error:', err);
    process.exit(1);
  }
})();
