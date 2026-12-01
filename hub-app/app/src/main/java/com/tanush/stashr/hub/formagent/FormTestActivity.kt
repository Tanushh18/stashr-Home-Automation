package com.tanush.stashr.hub.formagent

import android.app.Activity
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.TextView
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.widget.Toast

/**
 * A controlled, owned demo form used to verify screenshot + Accessibility + VLM + action + verification.
 * This activity never opens a third-party site and its final button only records a local demo success state.
 */
class FormTestActivity : Activity() {
    private var page = 0
    private lateinit var body: LinearLayout
    private val fields = linkedMapOf<String, EditText>()
    private val answers = linkedMapOf<String, String>()
    private var kotlinBox: CheckBox? = null
    private var nodeBox: CheckBox? = null
    private var workMode: RadioGroup? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        page = 0
        render()
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()
    private fun card(): GradientDrawable = GradientDrawable().apply {
        setColor(Color.WHITE)
        cornerRadius = dp(16).toFloat()
        setStroke(dp(1), Color.rgb(224, 230, 239))
    }
    private fun text(value: String, size: Float, color: Int = Color.rgb(29, 41, 57), bold: Boolean = false): TextView =
        TextView(this).apply {
            this.text = value
            textSize = size
            setTextColor(color)
            if (bold) typeface = Typeface.DEFAULT_BOLD
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
        }
    private fun button(label: String, action: () -> Unit): Button = Button(this).apply {
        text = label
        contentDescription = label
        isAllCaps = false
        minHeight = dp(52)
        setOnClickListener { action() }
    }
    private fun addField(label: String, key: String, inputType: Int) {
        body.addView(text(label, 14f, Color.rgb(71, 84, 103), true), margin(0, 14, 0, 5))
        val edit = EditText(this).apply {
            hint = label
            contentDescription = label
            this.inputType = inputType
            textSize = 16f
            minHeight = dp(52)
            setPadding(dp(14), dp(10), dp(14), dp(10))
            background = card()
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
            id = View.generateViewId()
        }
        fields[key] = edit
        body.addView(edit, match())
    }
    private fun margin(left: Int, top: Int, right: Int, bottom: Int): LinearLayout.LayoutParams =
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            setMargins(dp(left), dp(top), dp(right), dp(bottom))
        }
    private fun match(): LinearLayout.LayoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
    )
    private fun header(title: String, subtitle: String) {
        body.addView(text("STASHR VISUAL FORM LAB", 12f, Color.rgb(25, 116, 110), true), margin(0, 4, 0, 6))
        body.addView(text(title, 26f, Color.rgb(17, 24, 39), true), margin(0, 0, 0, 6))
        body.addView(text(subtitle, 14f, Color.rgb(91, 103, 121)), margin(0, 0, 0, 18))
    }
    private fun render() {
        fields.clear()
        val scroll = ScrollView(this).apply {
            setBackgroundColor(Color.rgb(246, 248, 251))
            isFillViewport = true
        }
        body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(22), dp(24), dp(22), dp(30))
        }
        scroll.addView(body)
        setContentView(scroll)

        when (page) {
            0 -> renderPersonal()
            1 -> renderPreferences()
            2 -> renderReview()
            else -> renderSuccess()
        }
    }
    private fun renderPersonal() {
        header("Demo job application", "Step 1 of 3 · Personal details")
        body.addView(text("The model should identify each field from the visible label, hint and screen layout.", 14f, Color.rgb(91, 103, 121)), margin(0, 0, 0, 12))
        addField("Full name", "fullName", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_WORDS)
        addField("Email address", "email", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS)
        addField("Phone number", "phone", InputType.TYPE_CLASS_PHONE)
        addField("Years of experience", "experience", InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL)
        addField("Current city", "location", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_WORDS)
        body.addView(button("Continue") {
            if (fields.values.any { it.text.isNullOrBlank() }) {
                Toast.makeText(this, "Let the visual agent fill the five demo fields first.", Toast.LENGTH_SHORT).show()
            } else {
                fields.forEach { (key, value) -> answers[key] = value.text?.toString().orEmpty() }
                page = 1
                render()
            }
        }, margin(0, 22, 0, 0))
    }
    private fun renderPreferences() {
        header("Skills and preferences", "Step 2 of 3 · Choose options")
        body.addView(text("Which skills do you have?", 15f, Color.rgb(71, 84, 103), true), margin(0, 4, 0, 8))
        kotlinBox = CheckBox(this).apply {
            text = "Kotlin"
            contentDescription = "Kotlin"
            textSize = 16f
            minHeight = dp(48)
        }
        nodeBox = CheckBox(this).apply {
            text = "Node.js"
            contentDescription = "Node.js"
            textSize = 16f
            minHeight = dp(48)
        }
        body.addView(kotlinBox, match())
        body.addView(nodeBox, match())
        body.addView(text("Preferred work mode", 15f, Color.rgb(71, 84, 103), true), margin(0, 18, 0, 8))
        workMode = RadioGroup(this).apply { orientation = RadioGroup.VERTICAL }
        listOf("Remote", "Hybrid", "On-site").forEach { option ->
            val radio = RadioButton(this).apply {
                text = option
                contentDescription = option
                textSize = 16f
                minHeight = dp(48)
            }
            workMode?.addView(radio, match())
        }
        body.addView(workMode, match())
        body.addView(button("Review application") {
            if (workMode?.checkedRadioButtonId == -1) {
                Toast.makeText(this, "Choose one work mode for the demo.", Toast.LENGTH_SHORT).show()
            } else { page = 2; render() }
        }, margin(0, 22, 0, 0))
    }
    private fun renderReview() {
        header("Review your application", "Step 3 of 3 · Demo only")
        val summary = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = card()
            setPadding(dp(16), dp(14), dp(16), dp(14))
        }
        val mode = workMode?.let { group ->
            val checked = group.findViewById<RadioButton>(group.checkedRadioButtonId)
            checked?.text?.toString() ?: "Not selected"
        } ?: "Not selected"
        val rows = listOf(
            "Full name" to answers["fullName"].orEmpty(),
            "Email address" to answers["email"].orEmpty(),
            "Phone number" to answers["phone"].orEmpty(),
            "Years of experience" to answers["experience"].orEmpty(),
            "Current city" to answers["location"].orEmpty(),
            "Skills" to listOfNotNull(if (kotlinBox?.isChecked == true) "Kotlin" else null, if (nodeBox?.isChecked == true) "Node.js" else null).joinToString(", "),
            "Work mode" to mode
        )
        rows.forEach { (label, value) ->
            summary.addView(text(label, 12f, Color.rgb(110, 122, 139), true), margin(0, 4, 0, 0))
            summary.addView(text(value.ifBlank { "—" }, 16f), margin(0, 2, 0, 8))
        }
        body.addView(summary, margin(0, 8, 0, 0))
        body.addView(button("Submit test application") {
            page = 3
            render()
        }, margin(0, 22, 0, 0))
        body.addView(text("This button only completes the local demo. No real application is sent.", 12f, Color.rgb(110, 122, 139)), margin(0, 10, 0, 0))
    }
    private fun renderSuccess() {
        header("Demo application submitted successfully", "Visual form test completed")
        body.addView(text("All steps finished inside the owned Stashr Hub test activity.", 15f, Color.rgb(71, 84, 103)), margin(0, 10, 0, 20))
        body.addView(button("Start over") { page = 0; render() }, margin(0, 10, 0, 0))
        body.addView(button("Return to Stashr Hub") { finish() }, margin(0, 10, 0, 0))
    }
}
