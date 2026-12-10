package za.storenest.bankbridge

object DeveloperPanel {
    fun link(activity: BridgeActivity) {
        activity.button("Developer testing") { show(activity) }
    }

    private fun show(a: BridgeActivity) {
        a.page("Developer testing")
        a.line("Synthetic test data only. Events stay on this device.")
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
                }) { a.notice(it) }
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
        a.button("Connection status") { a.status() }
    }
}
