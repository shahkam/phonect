#!/bin/bash
# Phonect .deb post-remove: electron-builder's default behaviour plus
# removing the AppArmor profile installed by after-install.sh.

# Delete the link to the binary
if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --remove 'phonect' '/usr/bin/phonect'
else
    rm -f '/usr/bin/phonect'
fi

# Remove the AppArmor profile (not during upgrade: the new package's
# post-install reinstalls it, and removing it mid-upgrade could leave
# the running app without the userns permission).
if [ "$1" != "upgrade" ] && [ -e /etc/apparmor.d/phonect ]; then
    rm -f /etc/apparmor.d/phonect
    if hash apparmor_parser 2>/dev/null; then
        apparmor_parser -R /etc/apparmor.d/phonect 2>/dev/null || true
    fi
fi
