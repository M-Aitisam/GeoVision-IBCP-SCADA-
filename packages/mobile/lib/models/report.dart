/// Category and severity values as the server expects them, with their labels.
const reportCategories = {
  'drought_conditions': 'Drought',
  'flood_observation': 'Flood',
  'crop_damage': 'Crop Damage',
  'agricultural_stress': 'Agricultural Stress',
  'other_environmental': 'Other',
};

const reportSeverities = {'low': 'Low', 'moderate': 'Moderate', 'high': 'High', 'critical': 'Critical'};

class Report {
  const Report({
    required this.id,
    required this.regionId,
    required this.title,
    required this.observation,
    required this.status,
    required this.photoCount,
    this.category,
    this.severity,
    this.reportedAt,
    this.observedAt,
    this.latitude,
    this.longitude,
    this.locationDescription,
    this.operatorNote,
    this.adminNote,
  });

  final String id;
  final String regionId;
  final String title;
  final String observation;
  final String status;
  final int photoCount;
  final String? category;
  final String? severity;
  final DateTime? reportedAt;
  final DateTime? observedAt;
  final double? latitude;
  final double? longitude;
  final String? locationDescription;
  final String? operatorNote;
  final String? adminNote;

  factory Report.fromJson(Map<String, dynamic> json) => Report(
        id: json['report_id'] as String,
        regionId: json['region_id'] as String,
        title: json['title'] as String? ?? 'Field report',
        observation: json['observation'] as String? ?? '',
        status: json['verification_status'] as String,
        photoCount: json['photo_count'] as int? ?? 0,
        category: json['category'] as String?,
        severity: json['severity'] as String?,
        reportedAt: DateTime.tryParse('${json['reported_at']}'),
        observedAt: DateTime.tryParse('${json['observed_at']}'),
        latitude: (json['latitude'] as num?)?.toDouble(),
        longitude: (json['longitude'] as num?)?.toDouble(),
        locationDescription: json['location_description'] as String?,
        operatorNote: json['triage_notes'] as String?,
        adminNote: json['review_notes'] as String?,
      );
}

/// The body of POST /officer/reports.
class NewReport {
  const NewReport({
    required this.regionId,
    required this.category,
    required this.title,
    required this.observation,
    required this.severity,
    required this.observedAt,
    this.latitude,
    this.longitude,
    this.locationDescription,
  });

  final String regionId;
  final String category;
  final String title;
  final String observation;
  final String severity;
  final DateTime observedAt;
  final double? latitude;
  final double? longitude;
  final String? locationDescription;

  Map<String, dynamic> toJson() => {
        'region_id': regionId,
        'category': category,
        'title': title,
        // The server takes the text as "description" and returns it as "observation".
        'description': observation,
        'severity': severity,
        'latitude': latitude,
        'longitude': longitude,
        'observed_at': observedAt.toUtc().toIso8601String(),
        'location_description': locationDescription,
      };
}
