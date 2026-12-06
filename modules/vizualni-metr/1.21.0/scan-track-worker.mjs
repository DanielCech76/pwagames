import { createScanTracker } from './scan-tracks.mjs';

const tracker=createScanTracker();
self.onmessage=({data})=>{
  try {
    self.postMessage({index:data.index,...tracker.add(data)});
  } catch {
    // A bad frame must not stop subsequent tracking.
    self.postMessage({index:data.index,points:[],tracked:0,added:0,lost:0});
  }
};
