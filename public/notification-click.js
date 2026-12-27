// Opens the page a BFire notification points at (notification data.url) when it is tapped.
self.addEventListener('notificationclick', (event) => {
  const url = event.notification && event.notification.data && event.notification.data.url
  event.notification.close()
  if (!url || typeof url !== 'string') return
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (new URL(client.url).origin === new URL(url, self.location.origin).origin && 'focus' in client) {
          return client.focus().then((focused) => (focused && 'navigate' in focused ? focused.navigate(url) : focused))
        }
      }
      return self.clients.openWindow(url)
    }),
  )
})
