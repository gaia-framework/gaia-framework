#include "GaiaCommandDispatcher.h"
#include "GaiaEmbeddedProtocol.h"
#include <string.h>

namespace Gaia {

  GaiaCommandDispatcher::GaiaCommandDispatcher(const GaiaCommandRegistration* registrations, size_t count)
    : registrations(registrations), count(count) {
  }

  bool GaiaCommandDispatcher::dispatch(JsonObject command, JsonArray results) const {
    const char* action = command["action"] | "";

    for (size_t index = 0; index < count; index++) {
      if (strcmp(registrations[index].action, action) == 0) {
        registrations[index].handler(command, results);
        return true;
      }
    }

    addUnsupportedActionResult(results, command["id"] | "");
    return false;
  }

}
