#
#  Copyright (C) 2026 Tarik Khairalla (khairalla-code)
#   https://khairalla-code.com | https://github.com/tKhaira11a/wp-next-app-complete-.git
#
#  This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.
#
#  This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.
#
#  You should have received a copy of the GNU General Public License along with this program. If not, see <https://www.gnu.org/licenses/>.
#
#

# Kurzbefehle. Maßgeblich ist build.sh; dieses Makefile ruft es nur auf.
.PHONY: help build start stop restart logs status cleanup generate test

help:
	@./build.sh help
	@echo ""
	@echo "Zusätzlich:"
	@echo "  make generate   - Manifest-Komponenten neu generieren (tools/nextpress-gen)"
	@echo "  make test       - Tests: Generator, Block-Plugin (inkl. WP-Parität), Next.js"

build start stop restart logs status cleanup:
	./build.sh $@

generate:
	cd tools/nextpress-gen && npm run generate

test:
	cd tools/nextpress-gen && npm test
	cd nextpress_gb_element_plugin && npm run build && npm test
	cd wp-next-app && npm test
