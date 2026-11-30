// "Got it" button for the announcement display.
// Wiring: one leg of the push button to pin 2, the other leg to GND.
// No resistor needed: the internal pull-up keeps pin 2 HIGH until the button is pressed.
// On each debounced press, sends the line "BTN" to the Raspberry Pi over USB serial (9600 baud).

const int BUTTON_PIN = 2;
const unsigned long DEBOUNCE_MS = 50;

int lastReading = HIGH;          // raw reading from the previous loop
int stableState = HIGH;          // debounced state
unsigned long lastChangeMs = 0;  // when the raw reading last changed

void setup() {
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  pinMode(LED_BUILTIN, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  int reading = digitalRead(BUTTON_PIN);

  if (reading != lastReading) {
    lastChangeMs = millis();  // input is bouncing; restart the timer
    lastReading = reading;
  }

  // Accept the new state only after it has been steady for DEBOUNCE_MS.
  if (millis() - lastChangeMs > DEBOUNCE_MS && reading != stableState) {
    stableState = reading;
    if (stableState == LOW) {         // pressed (pull-up means LOW = pressed)
      Serial.println("BTN");
      digitalWrite(LED_BUILTIN, HIGH); // brief on-board LED blink as local feedback
      delay(100);
      digitalWrite(LED_BUILTIN, LOW);
    }
  }
}
