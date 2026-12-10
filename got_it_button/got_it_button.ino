// "Got it" button + smart home light for the announcement display.
// Wiring:
//   Button: one leg to pin 2, the other leg to GND. No resistor needed: the internal pull-up
//           keeps pin 2 HIGH until the button is pressed.
//   Light:  the Uno's built-in "L" LED (pin 13). No wiring needed.
//   Waiting LED (optional): pin 8 -> 220 ohm resistor -> LED long leg; LED short leg -> GND.
//           If nothing is plugged into pin 8, everything else still works.
//
// Arduino -> Pi (USB serial, 9600 baud): "BTN" on each debounced press.
// Pi -> Arduino: "WAIT"      = a message is waiting for Got it  -> pin 8 LED on
//                "URGENT"    = an urgent message is waiting      -> pin 8 LED blinks
//                "IDLE"      = nothing to acknowledge            -> pin 8 LED off
//                "LIGHT ON"  = laptop turned the light on        -> built-in LED on
//                "LIGHT OFF" = laptop turned the light off       -> built-in LED off

const int BUTTON_PIN = 2;
const int WAIT_LED_PIN = 8;
const int LIGHT_PIN = LED_BUILTIN;  // pin 13, the "L" LED on the board
const unsigned long DEBOUNCE_MS = 50;

int lastReading = HIGH;          // raw reading from the previous loop
int stableState = HIGH;          // debounced state
unsigned long lastChangeMs = 0;  // when the raw reading last changed

enum LedMode { LED_OFF, LED_SOLID, LED_BLINK };
LedMode waitMode = LED_OFF;
bool lightOn = false;
String incoming = "";            // characters of the line the Pi is sending

void setup() {
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  pinMode(LIGHT_PIN, OUTPUT);
  pinMode(WAIT_LED_PIN, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  readButton();
  readCommands();
  updateLeds();
}

void readButton() {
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
      // Quick flicker of the built-in LED so you can see the press registered,
      // then it goes back to whatever the light should be.
      digitalWrite(LIGHT_PIN, lightOn ? LOW : HIGH);
      delay(100);
      digitalWrite(LIGHT_PIN, lightOn ? HIGH : LOW);
    }
  }
}

// Reads lines from the Pi one character at a time (never blocks the button).
void readCommands() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n') {
      incoming.trim();  // drops a stray \r
      if (incoming == "WAIT") waitMode = LED_SOLID;
      else if (incoming == "URGENT") waitMode = LED_BLINK;
      else if (incoming == "IDLE") waitMode = LED_OFF;
      else if (incoming == "LIGHT ON") lightOn = true;
      else if (incoming == "LIGHT OFF") lightOn = false;
      incoming = "";    // unknown lines are just ignored
    } else if (incoming.length() < 16) {
      incoming += c;    // cap the length so junk can't fill memory
    }
  }
}

void updateLeds() {
  digitalWrite(LIGHT_PIN, lightOn ? HIGH : LOW);

  if (waitMode == LED_SOLID) digitalWrite(WAIT_LED_PIN, HIGH);
  else if (waitMode == LED_BLINK) digitalWrite(WAIT_LED_PIN, (millis() / 250) % 2 ? HIGH : LOW);
  else digitalWrite(WAIT_LED_PIN, LOW);
}
