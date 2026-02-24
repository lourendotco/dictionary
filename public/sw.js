console.log('Hello from the service worker!');

self.addEventListener('install', (event) => {
  this.skipWaiting();
  console.log('Service worker installing...');
  // Perform install steps
});

self.addEventListener('activate', (event) => {
  console.log('Service worker activating...');
  // Perform activate steps
});

self.addEventListener('fetch', (event) => {
  console.log('Fetching:', event.request.url, event.request.url.indexOf("localhost"));
  if (event.request.url.indexOf("localhost") > -1) {
    console.log("devolopinf mode")
  }
  // You can intercept fetch requests here and respond with cached resources if needed
});

console.log('update234')