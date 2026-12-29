# Sending to another system

See [the language and the checked example](language.md#sending-to-another-system).
Review both the receiver in the contract and the actual address and account before connecting them.
The operator is responsible for matching the two. A change to installation files does not appear in a source comparison.

Run `skimra dev apps/payroll.skim` to try the button without any network traffic.
After a successful button the terminal says which receiver would get a message.
This stores the app's own changes, including its sent flag, but no message.
Use separate test data. A connected dev server really delivers, including earlier waiting messages.

For delivery use `--connect connections.json` with dev or run. Run requires it when there are receivers.
Keep this file and the header files outside both the repository and the folder served by `--site`.
Give exactly one entry per receiver.

```json
{
  "Payroll": {
    "url": "https://payroll.example.org/hours",
    "headersFile": "payroll.secret",
    "body": { "employee": "{person}", "hours": "{hours}", "subject": "Hours for {person}" }
  }
}
```

The optional header file is a JSON object of string headers such as
`{"Authorization":"Bearer …"}`, relative to the connections file.
Without `body` the JSON object has the fields of the receiver. In an object or array template,
a whole placeholder preserves the type. Inside a longer string it becomes text.
Dates and times are strings. Values are substituted once and JSON-encoded.
Only fixed HTTPS addresses are allowed. The app supplies no address, path or headers.

The queue holds up to 500 encrypted messages that wait, and 5,000 with those that failed. Each message and each
configuration file is limited to 64 KiB. If the message cannot be queued, the entire button
fails. A successful button means queued. It says nothing about delivery.

One message at a time goes by POST with a three-second timeout. Any 2xx status counts
as delivered and removes the message. Response bodies are discarded and redirects are never followed.
It is tried again after 1, 4 and 16 seconds, 1 and 5 minutes, and then every 15 minutes until a day has passed.
Then it has failed.
A crash after delivery can cause a repeat. The receiver must deduplicate by the
`Idempotency-Key` header, which stays the same even on manual retry.

## After a failure or restore

- `skimra sent app.skim` lists the id, receiver, state and number of tries. It shows no contents.
- A failed or held message stays encrypted until removed or retried, or for 30 days. A restored queue is held,
  including messages that were waiting when the copy was made. An address or receiver
  definition that no longer matches also holds a message. Restore the original destination first.
- Check the id with the receiver. Use `skimra sent app.skim remove <id>` for an idle message
  already delivered or no longer needed. Use `skimra sent app.skim retry <id>` only for a
  failed or held message still needed. This starts a new retry period. A connected server
  must be running to deliver it. After a long outage `skimra sent app.skim retry all` does the same
  for all that failed, but not for those held. Never replay a backup wholesale.

The random leak search compares dry-run payloads at commit, including the decision to send.
It does not exercise external services, authorised sends, timing, queue pressure or responses.
The HTTPS suite uses OpenSSL to make a short-lived loopback certificate for its own server.
