/* Starts the full engine with a smaller memory reservation. stockfish-19.js asks for up to 2 GB of shared
   memory up front, which iPhones often refuse. Use: phone.js?max=<64 KB pages>#<path to the .wasm>.
   The engine starts its threads from this same URL, so they come through here too. */
const max=+new URLSearchParams(location.search).get('max'),Memory=WebAssembly.Memory;
WebAssembly.Memory=function(d){return new Memory(max&&d.shared?{...d,maximum:Math.min(max,d.maximum)}:d)};
WebAssembly.Memory.prototype=Memory.prototype;
importScripts('stockfish-19.js');
