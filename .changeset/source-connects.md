---
"@volvel/sdk": minor
---

### For operators

- **Volvel checks every server that a data source connects to.**
  A SQL Server can redirect a connection to another server, and Volvel now checks that server as it
  checks the source's host. The control plane checks it against `EGRESS_ALLOW`, and a worker checks
  it against `WORKER_SOURCE_ALLOW`. If the setting does not allow the server, Volvel refuses the
  connection.

### For tenant developers

- **A data source's host is a host name or an IP address.**
  A path, such as `/var/run/postgresql`, is refused by the binding and by the worker. Volvel
  connects to a source over the network, not through a Unix socket.
- **Check the host of each data source binding before you upgrade.**
  A host that is not a host name or an IP address now fails a deploy of the binding and a read from
  the source. For example, a host with a space at the end fails. To fix it, edit the host so that it
  holds only the server's name or address, and deploy again.
- **A MySQL connection is closed if the server refuses its session settings.**
  The control plane sets each MySQL session to UTC and read-only, with a limit of 15 seconds for
  each statement. If the server refuses these settings, Volvel closes the connection and shows the
  error from the server. Before, Volvel used the connection without the settings.
