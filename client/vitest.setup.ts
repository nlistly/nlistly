import { afterEach } from "vitest";
import { disableAutoUnmount, enableAutoUnmount } from "@vue/test-utils";

disableAutoUnmount();
enableAutoUnmount(afterEach);
