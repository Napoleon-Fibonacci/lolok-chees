Engine terpasang (build nmrugg klasik, single-threaded):

  stockfish.js    2.3 MB
  stockfish.wasm  1.4 MB

Sumber: https://github.com/nmrugg/stockfish.js
(asset stockfish.js / stockfish.wasm)

Engine dijalankan langsung dari content.js lewat Blob Worker - tidak ada
offscreen document atau background service worker. Nama file harus tetap
stockfish.js / stockfish.wasm karena content.js mencarinya di engine/*.

Kalau mau engine lebih kuat, ganti dengan build single penuh (wasm lebih
besar) - nama file tetap sama supaya content.js tidak perlu diubah.
