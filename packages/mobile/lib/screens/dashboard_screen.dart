import 'package:material_ui/material_ui.dart';
import 'package:intl/intl.dart';

import '../api/officer_api.dart';
import '../models/district.dart';
import '../widgets/loading.dart';
import '../widgets/severity_badge.dart';

class DashboardScreen extends StatelessWidget {
  const DashboardScreen({super.key, required this.onNewReport, required this.onOpenTab});

  final VoidCallback onNewReport;

  /// 1 reports, 2 alerts, 3 profile.
  final void Function(int tab) onOpenTab;

  @override
  Widget build(BuildContext context) => LoadedList<List<DistrictOverview>>(
        load: OfficerApi.overview,
        builder: (districts) => [
          if (districts.isEmpty)
            const Card(child: ListTile(title: Text('No district assigned'), subtitle: Text('Ask an administrator to assign a district to your account.'))),
          for (final d in districts) ..._district(context, d),
          Row(children: [
            Expanded(child: FilledButton.icon(onPressed: onNewReport, icon: const Icon(Icons.add), label: const Text('New Report'))),
            const SizedBox(width: 12),
            Expanded(child: OutlinedButton.icon(onPressed: () => onOpenTab(1), icon: const Icon(Icons.assignment_outlined), label: const Text('My Reports'))),
          ]),
          const SizedBox(height: 8),
          Row(children: [
            Expanded(child: OutlinedButton.icon(onPressed: () => onOpenTab(2), icon: const Icon(Icons.notifications_outlined), label: const Text('Alerts'))),
            const SizedBox(width: 12),
            Expanded(child: OutlinedButton.icon(onPressed: () => onOpenTab(3), icon: const Icon(Icons.person_outline), label: const Text('Profile'))),
          ]),
        ],
      );

  List<Widget> _district(BuildContext context, DistrictOverview d) {
    final text = Theme.of(context).textTheme;
    final date = DateFormat('d MMM yyyy');
    return [
      Card(
        child: ListTile(
          leading: const Icon(Icons.location_on_outlined),
          title: Text(d.district.name, style: text.titleLarge),
          subtitle: Text(d.district.province ?? ''),
        ),
      ),
      Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Expanded(
          child: _Figure(
            label: 'Drought score',
            value: d.droughtScore == null ? '—' : '${d.droughtScore!.round()}',
            below: d.droughtLevel == null ? null : SeverityBadge.drought(d.droughtLevel!),
          ),
        ),
        Expanded(child: _Figure(label: 'Active alerts', value: '${d.openAlerts}')),
      ]),
      Padding(
        padding: const EdgeInsets.symmetric(horizontal: 4),
        child: Text(
          'Score: 0 driest, 100 healthiest.${d.scoreDate == null ? '' : ' Measured ${date.format(d.scoreDate!)}.'}',
          style: text.bodySmall,
        ),
      ),
      const SizedBox(height: 8),
      Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('7-day forecast', style: text.titleMedium),
            const SizedBox(height: 8),
            if (d.forecast.isEmpty) const Text('No forecast is stored for this district.'),
            for (final day in d.forecast)
              SizedBox(
                height: 36,
                child: Row(children: [
                  Expanded(flex: 3, child: Text('Day ${day.day}, ${DateFormat('d MMM').format(day.date)}')),
                  Expanded(
                    flex: 3,
                    child: Align(alignment: Alignment.centerLeft, child: day.level == null ? const Text('—') : SeverityBadge.drought(day.level!)),
                  ),
                  Text(day.confidence == null ? '—' : '${(day.confidence! * 100).round()}%'),
                ]),
              ),
            if (d.forecast.any((day) => day.level == null)) ...[
              const SizedBox(height: 8),
              Text('% is confidence. — means no forecast was made for that day.', style: text.bodySmall),
            ],
          ]),
        ),
      ),
      const SizedBox(height: 16),
    ];
  }
}

class _Figure extends StatelessWidget {
  const _Figure({required this.label, required this.value, this.below});

  final String label;
  final String value;
  final Widget? below;

  @override
  Widget build(BuildContext context) => Card(
        child: Container(
          constraints: const BoxConstraints(minHeight: 128),
          padding: const EdgeInsets.all(16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(label),
            Text(value, style: Theme.of(context).textTheme.displaySmall),
            if (below != null) below!,
          ]),
        ),
      );
}
