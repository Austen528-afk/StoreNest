package za.storenest.bankbridge

object DeveloperPanel {
    fun link(activity: BridgeActivity) {
        activity.button("Developer testing") { show(activity) }
    }

    private fun show(a: BridgeActivity) {
        a.page("Developer testing")
        a.line(if (LabTransport.enabled) "Synthetic evidence can be sent to the enrolled local TLS receiver."
            else "Synthetic test data only. Events stay on this device.")
        a.line("R30 coverage · " + CoverageThreshold().describe(3000))
        fun add(label: String, build: (LocalQueue) -> List<TestRow>) {
            a.button(label) {
                a.runLocal({
                    val queue = BridgeDb.open(a).queue()
                    build(queue).joinToString("\n") { row ->
                        val result = queue.record(SyntheticEvidence.validate(row.body))
                        val ref = com.google.gson.JsonParser.parseString(row.body).asJsonObject["reference"]
                        "$result · $ref · ${row.id}"
                    }
                }) { a.notice(it); UploadSchedule.wake(a) }
            }
        }
        for (rand in listOf(30, 35, 100)) {
            add("Generate R$rand.00") { listOf(SyntheticEvidence.generate(rand * 100L)) }
        }
        add("Generate R35.00 without a reference") { listOf(SyntheticEvidence.generate(3500, true)) }
        add("Replay the last synthetic ID") { queue -> listOfNotNull(queue.last()) }
        add("Two R35.00 events with different references") {
            listOf(SyntheticEvidence.generate(3500), SyntheticEvidence.generate(3500))
        }
        a.button("Post synthetic parser fixture") { FixturePublisher.post(a) }
        if (LabTransport.enabled) {
            val input = android.widget.EditText(a).apply { hint = "Local operator challenge JSON" }
            a.button("Enroll with local test receiver") {
                android.app.AlertDialog.Builder(a).setTitle("Synthetic lab enrollment").setView(input.apply {
                    (parent as? android.view.ViewGroup)?.removeView(this)
                    text.clear()
                }).setPositiveButton("Enroll") { _, _ ->
                    val challenge = input.text.toString()
                    input.text.clear()
                    a.runLocal({
                        LabTransport.redeem(BridgeDb.open(a), org.json.JSONObject(challenge))
                        UploadSchedule.recover(a)
                        "Enrolled for loopback TLS"
                    }) { a.notice(it) }
                }.setNegativeButton("Cancel",null).show()
            }
            a.button("Resume after checking clock and enrollment") {
                a.runLocal({
                    BridgeDb.open(a).outbox().resumeReviewed(DeviceIdentity.fingerprint())
                    UploadSchedule.recover(a)
                    "Rechecking local enrollment"
                }) { a.notice(it) }
            }
            a.button("Confirm operator-revoked enrollment") {
                android.app.AlertDialog.Builder(a).setMessage("Permanently block pending uploads for this local device?")
                    .setPositiveButton("Confirm revocation") { _, _ -> a.runLocal({
                        val box = BridgeDb.open(a).outbox()
                        box.confirmRevoked(requireNotNull(box.enrollment()).device,System.currentTimeMillis())
                        "Revocation recorded"
                    }) { a.notice(it) } }.setNegativeButton("Cancel",null).show()
            }
        }
        a.button("Connection status") { a.status() }
    }
}
