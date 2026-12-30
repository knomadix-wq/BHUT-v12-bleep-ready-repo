import {farOutAlbum} from './discovery.mjs';
test('Far Out requires genre and album review, not just a dance headline',()=>{
  const row = {categories:['Album Reviews','Electronic'],headline:'Serokolo 7 – ‘Maramfa Musick Pro’ album review: Dance music'};
  assert.deepEqual(farOutAlbum(row).slice(1),['Serokolo 7','Maramfa Musick Pro']);
  assert.equal(farOutAlbum({...row,categories:['Album Reviews','Soft Rock']}),null);
  assert.equal(farOutAlbum({...row,headline:'Artist – ‘Song’ single review'}),null);
});
import test from 'node:test';
import assert from 'node:assert/strict';
import {articleType, albumMetadata, matchesArtist, unique} from './discovery.mjs';
test('only electronic roundups and daily picks',()=>{
  assert.equal(articleType('/best-of-2026/the-best-electronic-music-of-2026'),'annual');
  assert.equal(articleType('/best-of-2026/the-best-metal-of-2026'), undefined);
  assert.equal(articleType('/album-of-the-day/record'),'daily');
  assert.equal(articleType('/best-electronic/month'),'monthly');
});
test('album date is publication not modification',()=>{
  const album=albumMetadata('<script type="application/ld+json">{"name":"Test","datePublished":"12 Feb 2027 00:00:00 GMT","dateModified":"2026-12-08","byArtist":{"name":"@"}}</script>');
  assert.equal(album.publishedAt,'2027-02-12T00:00:00.000Z');
  assert.equal(album.artist,'@');
});
test('reject unrelated artists with identical titles',()=>{
  assert.ok(matchesArtist("Sub Re - Kassel Jaeger | Spotify","Kassel Jaeger"));
  assert.ok(!matchesArtist("Sub Re - Other | Spotify","Kassel Jaeger"));
});
test('ID and artist/title deduplication',()=>{
  const a={artist:"@",title:"Test",spotifyId:"a"};
  assert.equal(unique([a,{...a,spotifyId:"b",title:" TEST "},{...a,title:"Other"}]).length,1);
});
