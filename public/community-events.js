document.querySelectorAll('[data-community-signup-form]').forEach((form) => {
    const ageInputs = [...form.querySelectorAll('input[type="number"]')];
    const summary = form.querySelector('[data-signup-summary]');
    const capacity = Number(form.dataset.capacity);
    const pricePerPerson = Number(form.dataset.pricePerPerson);
    const ageBandLabels = ['Under 13', '13–17', '18+'];
    const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

    function updateSummary() {
        const counts = ageInputs.map((input) => Number(input.value));
        const attendeeCount = counts.reduce((total, count) => total + (Number.isInteger(count) ? count : 0), 0);
        if (!attendeeCount) {
            summary.textContent = 'Enter the number of people in each age range to review your group size and total admission.';
        } else if (attendeeCount > capacity) {
            summary.textContent = `Your group has ${attendeeCount} people, more than this event's capacity of ${capacity}.`;
        } else {
            const total = Math.round(pricePerPerson * 100) * attendeeCount / 100;
            const ageSummary = counts
                .map((count, index) => `${ageBandLabels[index]}: ${count}`)
                .join(', ');
            summary.textContent = `Your group: ${attendeeCount} ${attendeeCount === 1 ? 'person' : 'people'} (${ageSummary}) · Admission: ${currency.format(pricePerPerson)} per person · Group total: ${currency.format(total)}.`;
        }
    }

    ageInputs.forEach((input) => input.addEventListener('input', updateSummary));
    form.addEventListener('submit', (event) => {
        const attendeeCount = ageInputs.reduce((total, input) => total + Number(input.value || 0), 0);
        if (!Number.isInteger(attendeeCount) || attendeeCount < 1 || attendeeCount > capacity) {
            event.preventDefault();
            summary.textContent = `Enter at least one attendee and no more than ${capacity} people.`;
            ageInputs[0].focus();
        }
    });
    updateSummary();
});

document.querySelectorAll('[data-confirm-delete-event]').forEach((form) => {
    form.addEventListener('submit', (event) => {
        if (!window.confirm('Permanently delete this event and all sign-up records? Cancellation emails will be sent to active attendees and waitlisted contacts.')) {
            event.preventDefault();
        }
    });
});
